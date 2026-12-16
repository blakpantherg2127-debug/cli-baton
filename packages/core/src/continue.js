// `cli-baton continue`: pick up the latest Claude Code or Codex session for this folder on another
// agent, in the same repo. In a terminal it opens that agent's own interactive UI with the handoff
// loaded; with --print it runs one headless agent turn and streams it. `cli-baton run`: one prompt
// with failover.
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { latestSession, claudeProjectsDir, codexSessionsDir, claudeSlug } from "./locate.js";
import { GatewayError } from "./errors.js";
import { fromClaudeCode, fromCodexRollout, validateSession } from "./spec.js";
import { redactDeep } from "./redact.js";
import { agyActivityMs, pickAgySession } from "./acp-sessions.js";
import { agyBin } from "./adapters/agy.js";
import { readLineage, writeLineage, writeHandoffFiles, firstMessage, interactiveCommand, runInteractive, INTERACTIVE } from "./interactive.js";
import { SELF } from "./self.js";

const TOOL_NAMES = { claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", agy: "Antigravity" };
// Agents that work best for continuing a coding task, in order. Anything else agent-capable follows.
const PREFERENCE = ["codex", "claude", "gemini-cli", "agy", "acp"];
const HANDOFF_MESSAGE = /^Read \.clibaton\/handoff\.md first/;

/**
 * Ready targets that can carry on the work, other than the tool the session came from, best
 * first. Headless needs agent mode; opening an agent's own UI (interactive) needs only that UI.
 */
export function continuationTargets(gw, fromTool, { interactive = false } = {}) {
  const rank = (a) => { const i = PREFERENCE.indexOf(a); return i < 0 ? PREFERENCE.length : i; };
  return gw.status().targets
    .filter((t) => t.state === "ready" && (t.capabilities?.agentMode || (interactive && INTERACTIVE[gw.config.targets[t.target]?.adapter])) && gw.config.targets[t.target]?.adapter !== fromTool)
    .sort((a, b) => rank(gw.config.targets[a.target].adapter) - rank(gw.config.targets[b.target].adapter))
    .map((t) => t.target);
}

/** `--on codex` may name a target id or an agent (adapter); returns matching target ids. */
export function resolveOn(gw, on) {
  const name = on.replace(/^@/, "");
  if (gw.config.targets[name]) return [name];
  const byAdapter = Object.entries(gw.config.targets).filter(([, t]) => t.adapter === name || (name === "gemini" && t.adapter === "gemini-cli")).map(([id]) => id);
  if (byAdapter.length) return byAdapter;
  throw new GatewayError(`unknown agent or target "${on}"`, { code: "UNKNOWN_MODEL", hint: `Known targets: ${Object.keys(gw.config.targets).join(", ")}` });
}

async function streamTurn(gw, model, prompt, opts, out) {
  let result = null, wrote = false;
  for await (const ev of gw.stream(model, prompt, opts)) {
    if (ev.type === "text") { out.write(ev.delta); wrote = true; }
    else if (ev.type === "done" || ev.type === "result") result = ev.result;
  }
  if (result && !wrote && result.text) out.write(result.text);
  out.write("\n");
  return result;
}

// Claude Code names its log <session-uuid>.jsonl; Codex names it rollout-<time>-<thread-uuid>.jsonl.
// Both ids are what the tool itself uses, so --file and auto-discovery agree.
export function sessionIdOfFile(file) {
  const base = String(file).replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "");
  return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(base)?.[1] ?? base;
}

function convert(tool, text) { return tool === "claude" ? fromClaudeCode(text) : fromCodexRollout(text); }

// A preview imports a snapshot. The original tool may keep writing it, even in the same clock
// tick. Compare the *redacted* records by occurrence, not by timestamp or transcript length:
// repeated messages are legitimate and cli-baton's own turns may now be interleaved. ACP
// synthesizes new timestamps for the entire transcript every time the conversation grows.
function mergeSource(gw, id, source, records) {
  const stored = gw.sessions.records(id);
  const marker = stored.findIndex((r) => r.type === "native" && !r.actor?.target && r.actor.tool === source.tool && r.id === source.id);
  const seen = new Map();
  const key = (r) => JSON.stringify([r.type, source.tool === "agy" ? null : r.ts, r.role, r.text, r.command, r.todos, r.windows]);
  // Older imports have no sourceId on the individual records. Their native record ends the import.
  stored.forEach((r, i) => {
    if (r.sourceId !== source.id && !(i < marker && !r.sourceId && !r.actor?.target)) return;
    const k = key(r);
    seen.set(k, (seen.get(k) ?? 0) + 1);
  });
  const added = [];
  for (const r of records) {
    if (!["turn", "command", "quota"].includes(r.type) && !(r.type === "workspace" && r.todos)) continue;
    const k = key(redactDeep(r, gw.redact));
    if (seen.get(k)) seen.set(k, seen.get(k) - 1);
    else added.push({ ...r, sourceId: source.id });
  }
  if (marker === -1) added.push(records.find((r) => r.type === "native"));
  if (added.length) gw.sessionStore.appendWith(id, {}, added);
  return added.filter((r) => r.type === "turn").length;
}

/**
 * Imports the latest Claude Code / Codex session for a folder, or finds the cli-baton session it
 * belongs to. Returns { id, source, owner, session, message, switchFrom }.
 * - A log written by an agent cli-baton ran headless (`--print`) belongs to that session (native id).
 * - A log from an interactive session that `continue` opened is merged back into its session
 *   (lineage), so the history spans every tool the task went through.
 */
export async function pickUp(gw, o) {
  const env = o.env ?? process.env;
  let source;
  if (o.file) {
    if (!["claude", "codex"].includes(o.from)) throw new GatewayError("--file needs --from claude|codex", { code: "INVALID_REQUEST" });
    source = { tool: o.from, file: o.file, id: sessionIdOfFile(o.file), mtime: statSync(o.file).mtimeMs };
  } else {
    source = o.from === "agy" ? null : latestSession(o.cwd, { from: o.from, env });
    // Antigravity: asked over ACP only when it may hold the newest session (one stat call decides).
    const agy = (o.from === "agy" || !o.from) ? agyBin(env) : null;
    if (agy && (o.from === "agy" || agyActivityMs(env) > (source?.mtime ?? 0))) {
      // An imported agy session may have grown since the preview. Only our own runs are complete locally.
      const a = await pickAgySession({ bin: agy, env, cwd: o.cwd, since: source?.mtime ?? 0, wantRecords: (s) => o.fresh || !ownerSession(gw, s.id) }).catch(() => null);
      if (a) source = { ...a.source, records: a.records };
    }
    if (!source) {
      throw new GatewayError(`no ${o.from ? TOOL_NAMES[o.from] : "Claude Code, Codex or Antigravity"} session found for ${o.cwd}`, {
        code: "INVALID_REQUEST",
        hint: `cli-baton looked in ${join(claudeProjectsDir(env), claudeSlug(o.cwd))}, ${codexSessionsDir(env)}${agyBin(env) ? " and Antigravity's session list" : ""}. Run it from the folder where you used the agent, or pass --file <log> --from claude|codex.`
      });
    }
  }
  // Prefer the tool's own id even for --file (e.g. a copied/renamed log).
  const records = source.file ? convert(source.tool, readFileSync(source.file, "utf8")) : source.records;
  const native = records?.find((r) => r.type === "native");
  if (native) source.id = native.id;
  const owner = o.fresh ? null : ownerSession(gw, source.id);
  if (owner) return { id: owner, source, owner, session: gw.sessionStore.load(owner), switchFrom: null,
    message: `Continuing cli-baton session ${owner} (the latest ${TOOL_NAMES[source.tool]} log came from cli-baton's last run).` };

  // A concurrent session for the same tool and folder is not necessarily the UI we opened.
  const prior = o.fresh ? null : importedSession(gw, source.id, source.tool);
  const lin = o.fresh ? null : readLineage(gw);
  const launch = records.find((r) => r.role === "user" && HANDOFF_MESSAGE.test(r.text));
  const linked = lin?.tool === source.tool && launch && Date.parse(launch.ts) >= lin.launchedAt - 5000 && gw.sessionStore.exists(lin.sessionId);
  // A short display id is not identity. Nearby Codex sessions can share the first 8 UUID digits.
  const short = `${source.tool}-${String(source.id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8)}`;
  const id = prior ?? (linked ? lin.sessionId : gw.sessionStore.exists(short) ? `${short}-${randomUUID()}` : short);
  records[0] = { ...records[0], id };
  if (!native) records.push({ type: "native", ts: records[0].created, actor: { tool: source.tool }, id: source.id, kind: "session" });
  if (launch) {
    // Keep the user's next step, not the launch boilerplate.
    launch.text = (/Next step from me: ([\s\S]*)$/.exec(launch.text)?.[1] ?? "").trim();
    if (!launch.text) records.splice(records.indexOf(launch), 1);
  }
  const v = validateSession(records);
  if (!v.ok) throw new GatewayError(`not a valid imported session: ${v.errors[0].message}`, { code: "INVALID_REQUEST", details: v.errors });
  let message, merged;
  if (prior || linked) {
    merged = mergeSource(gw, id, source, records);
    message = merged ? `Merged ${merged} new turn(s) from your ${TOOL_NAMES[source.tool]} session into cli-baton session ${id}.`
      : `Continuing cli-baton session ${id} (already imported, no new turns).`;
  } else {
    const count = gw.sessionStore.importRecords(id, records);
    message = `Imported your ${TOOL_NAMES[source.tool]} session from ${new Date(source.mtime).toLocaleString()} (${count} records) as ${id}.`;
  }
  return { id, source, owner: linked ? id : null, session: gw.sessionStore.load(id), message, switchFrom: source.tool, merged };
}

const NONE_READY = (from) => new GatewayError(`no other agent is ready to continue a ${TOOL_NAMES[from] ?? from} session`, {
  code: "ALL_TARGETS_UNAVAILABLE",
  hint: `Install and sign in to another agent CLI (codex, claude, gemini), then run \`${SELF} detect\`. \`${SELF} status\` shows which ones are cooling down.`
});

/**
 * @param {import("./gateway.js").Gateway} gw
 * @param {{cwd: string, from?: "claude"|"codex", file?: string, on?: string, prompt?: string, show?: boolean, fresh?: boolean,
 *   verify?: string, allowEdits?: boolean, interactive?: boolean, env?: object, out?: {write(s:string):void}, info?: (s:string)=>void, spawnFn?: Function}} o
 */
export async function continueSession(gw, o) {
  const out = o.out ?? process.stdout, info = o.info ?? ((s) => process.stderr.write(`${s}\n`));
  const { id, source, owner, session, message, switchFrom } = await pickUp(gw, o);
  info(message);
  if (o.show) {
    const h = await gw.sessions.handoff(id);
    out.write(`${h.text}\n`);
    return { id, shown: true, turns: session.turns.length };
  }
  const last = owner && !switchFrom ? session.lastTarget : null;
  const ready = o.on ? resolveOn(gw, o.on) : continuationTargets(gw, switchFrom, { interactive: Boolean(o.interactive) });
  const ordered = last && ready.includes(last) ? [last, ...ready.filter((t) => t !== last)] : ready;
  if (!ordered.length) throw NONE_READY(source.tool);

  if (o.interactive) {
    const pick = ordered.map((t) => interactiveCommand(gw, t, firstMessage(o.prompt))).find(Boolean);
    if (!pick) {
      throw new GatewayError(`none of the ready agents (${ordered.join(", ")}) has an interactive UI cli-baton can open`, { code: "ALL_TARGETS_UNAVAILABLE", hint: `Use --print to continue headless, or install one of: ${Object.values(INTERACTIVE).map((x) => x.name).join(", ")}.` });
    }
    const files = await writeHandoffFiles(gw, id, { fromName: TOOL_NAMES[source.tool] });
    writeLineage(gw, { sessionId: id, tool: pick.tool, target: pick.target, launchedAt: Date.now(), mergedUpTo: {} });
    info(`Opening ${pick.name} with the handoff (${files.turns} earlier turns: .clibaton/handoff.md, full conversation in .clibaton/transcript.md).\nWork there as usual. When you leave it, or it hits a limit, run \`${SELF} continue\` again to carry on elsewhere.\n`);
    const r = await runInteractive(pick, { cwd: o.cwd, env: gw.env, spawnFn: o.spawnFn });
    if (r.error) throw new GatewayError(`could not open ${pick.name}: ${r.error.message}`, { code: "CLI_NOT_FOUND" });
    info(`\n${pick.name} closed. Session ${id} continues: run \`${SELF} continue\` to pick it up on another agent.`);
    return { id, target: pick.target, interactive: true, exitCode: r.code };
  }

  const prompt = o.prompt ?? "Continue the task where we left off. Check the current state of the repo first.";
  let lastError;
  for (const target of ordered) {
    const model = `@${target}`;
    try {
      info(`Continuing on ${target} in ${o.cwd} …\n`);
      const r = await streamTurn(gw, model, prompt, { sessionId: id, mode: "agent", cwd: o.cwd, ...(o.verify ? { verify: o.verify } : {}), ...(o.allowEdits ? { allowEdits: true } : {}) }, out);
      info(`\n↪ ${r?.handoff ? `handoff from ${r.handoff.from} (${r.handoff.tokens} tokens)` : "continued"} on ${r?.target ?? target} · session ${id}.${o.allowEdits ? "" : " (Without --allow-edits the agent may only be able to read; add it to let it edit files here.)"} Run again to keep going.`);
      return { id, target: r?.target, handoff: r?.handoff ?? null };
    } catch (e) {
      lastError = e;
      if (o.on && ordered.length === 1) throw e;
      // Show the backend's own reason (e.g. AUTH_REQUIRED: Not logged in), not the wrapper code.
      const a = e.attempts?.[0];
      info(`  ${target} could not continue: ${a?.code ?? e.code ?? "error"}${a?.reason ? `: ${a.reason}` : ""}${(a?.hint ?? e.hint) ? `\n    hint: ${a?.hint ?? e.hint}` : ""}`);
    }
  }
  throw lastError;
}

/** `cli-baton run`: one prompt (optionally in a session and in agent mode), streamed. */
export async function runPrompt(gw, { prompt, model = "best", sessionId, agent = false, allowEdits = false, cwd, verify, json = false, out = process.stdout, info = (s) => process.stderr.write(`${s}\n`) }) {
  if (!prompt) throw new GatewayError('usage: cli-baton run "<prompt>" [--model best] [--session id] [--agent [--allow-edits]] [--verify "npm test"]', { code: "INVALID_REQUEST" });
  const opts = { ...(sessionId ? { sessionId } : {}), ...(agent ? { mode: "agent", cwd, ...(allowEdits ? { allowEdits: true } : {}) } : {}), ...(verify ? { verify } : {}) };
  if (json) {
    const r = await gw.run(model, prompt, opts);
    out.write(`${JSON.stringify({ text: r.text, target: r.target, usage: r.usage, handoff: r.handoff ?? null, sessionId: sessionId ?? null })}\n`);
    return r;
  }
  const r = await streamTurn(gw, model, prompt, opts, out);
  info(`— ${r?.target ?? model}${r?.handoff ? `, continued from ${r.handoff.from}` : ""}${sessionId ? ` · session ${sessionId}` : ""}`);
  return r;
}

/** The cli-baton session that imported this tool session id earlier, if any. */
export function importedSession(gw, sourceId, tool) {
  if (!sourceId) return null;
  for (const { id } of gw.sessionStore.list()) {
    try { if (gw.sessions.records(id).some((r) => r.type === "native" && !r.actor?.target && (!tool || r.actor?.tool === tool) && r.id === String(sourceId))) return id; } catch { /* unreadable session: skip */ }
  }
  return null;
}

/** The cli-baton session that recorded this native session id (from an agent it ran), if any. */
export function ownerSession(gw, nativeId) {
  if (!nativeId) return null;
  for (const { id } of gw.sessionStore.list()) {
    try { if (Object.values(gw.sessionStore.load(id).natives).includes(String(nativeId))) return id; } catch { /* unreadable session: skip */ }
  }
  return null;
}
