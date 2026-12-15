// `cli-baton continue`: pick up the latest Claude Code or Codex session for this folder on another
// agent, in the same repo, with cli-baton's handoff. `cli-baton run`: one prompt with failover.
// Both stream the answer as it arrives.
import { readFileSync, statSync } from "node:fs";
import { latestSession, claudeProjectsDir, codexSessionsDir, claudeSlug } from "./locate.js";
import { GatewayError } from "./errors.js";

const TOOL_NAMES = { claude: "Claude Code", codex: "Codex" };
// Agents that work best for continuing a coding task, in order. Anything else agent-capable follows.
const PREFERENCE = ["codex", "claude", "gemini-cli", "agy", "acp"];

/** Ready agent-capable targets other than the tool the session came from, best first. */
export function continuationTargets(gw, fromTool) {
  const rank = (a) => { const i = PREFERENCE.indexOf(a); return i < 0 ? PREFERENCE.length : i; };
  return gw.status().targets
    .filter((t) => t.state === "ready" && t.capabilities?.agentMode && gw.config.targets[t.target]?.adapter !== fromTool)
    .sort((a, b) => rank(gw.config.targets[a.target].adapter) - rank(gw.config.targets[b.target].adapter))
    .map((t) => t.target);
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

/**
 * @param {import("./gateway.js").Gateway} gw
 * @param {{cwd: string, from?: "claude"|"codex", file?: string, on?: string, prompt?: string, show?: boolean, fresh?: boolean, verify?: string, env?: object, out?: {write(s:string):void}, info?: (s:string)=>void}} o
 */
/**
 * Imports the latest Claude Code / Codex session for a folder (or reuses the cli-baton session that
 * already holds it). Returns { id, source, owner, session, message }.
 */
export function pickUp(gw, o) {
  const env = o.env ?? process.env;
  let source;
  if (o.file) {
    if (!o.from) throw new GatewayError("--file needs --from claude|codex", { code: "INVALID_REQUEST" });
    source = { tool: o.from, file: o.file, id: o.file.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, ""), mtime: statSync(o.file).mtimeMs };
  } else {
    source = latestSession(o.cwd, { from: o.from, env });
    if (!source) {
      throw new GatewayError(`no ${o.from ? TOOL_NAMES[o.from] : "Claude Code or Codex"} session found for ${o.cwd}`, {
        code: "INVALID_REQUEST",
        hint: `cli-baton looked in ${claudeProjectsDir(env)}/${claudeSlug(o.cwd)} and ${codexSessionsDir(env)}. Run it from the folder where you used the agent, or pass --file <log> --from claude|codex.`
      });
    }
  }
  // A log written by an agent cli-baton itself ran (the last `continue`) belongs to that cli-baton
  // session: keep going there instead of importing a handoff of a handoff.
  const owner = o.fresh ? null : ownerSession(gw, source.id);
  const id = owner ?? `${source.tool}-${String(source.id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8)}`;
  if (o.fresh && gw.sessionStore.exists(id)) gw.sessions.delete(id);
  let message;
  if (owner) message = `Continuing cli-baton session ${id} (the latest ${TOOL_NAMES[source.tool]} log came from cli-baton's last run).`;
  else if (gw.sessionStore.exists(id)) message = `Continuing cli-baton session ${id} (already imported; add --fresh to re-read the ${TOOL_NAMES[source.tool]} log).`;
  else {
    const r = gw.sessions.import(readFileSync(source.file, "utf8"), { from: source.tool, id });
    message = `Imported your ${TOOL_NAMES[source.tool]} session from ${new Date(source.mtime).toLocaleString()} (${r.records} records) as ${id}.`;
  }
  return { id, source, owner, session: gw.sessionStore.load(id), message };
}

export async function continueSession(gw, o) {
  const out = o.out ?? process.stdout, info = o.info ?? ((s) => process.stderr.write(`${s}\n`));
  const { id, source, owner, session, message } = pickUp(gw, o);
  info(message);
  if (o.show) {
    const h = await gw.sessions.handoff(id);
    out.write(`${h.text}\n`);
    return { id, shown: true, turns: session.turns.length };
  }
  // Imported from a tool: continue on a different agent. Our own session: stay with the agent that
  // was doing the work while it is ready (native resume, no handoff), else switch.
  const last = owner ? session.lastTarget : null;
  const ready = continuationTargets(gw, owner ? null : source.tool);
  const ordered = last && ready.includes(last) ? [last, ...ready.filter((t) => t !== last)] : ready;
  const candidates = o.on ? [o.on] : ordered.map((t) => `@${t}`);
  if (!candidates.length) {
    throw new GatewayError(`no other agent is ready to continue a ${TOOL_NAMES[source.tool]} session`, {
      code: "ALL_TARGETS_UNAVAILABLE",
      hint: "Install and sign in to another agent CLI (codex, claude, gemini), then run `npx cli-baton detect`. `npx cli-baton status` shows which ones are cooling down."
    });
  }
  const prompt = o.prompt ?? "Continue the task where we left off. Check the current state of the repo first.";
  let lastError;
  for (const model of candidates) {
    try {
      info(`Continuing on ${model.replace(/^@/, "")} in ${o.cwd} …\n`);
      const r = await streamTurn(gw, model, prompt, { sessionId: id, mode: "agent", cwd: o.cwd, ...(o.verify ? { verify: o.verify } : {}) }, out);
      info(`\n↪ ${r?.handoff ? `handoff from ${r.handoff.from} (${r.handoff.tokens} tokens)` : "continued"} on ${r?.target ?? model} · session ${id}. Run again to keep going, or \`npx cli-baton run "<next step>" --session ${id} --agent\`.`);
      return { id, target: r?.target, handoff: r?.handoff ?? null };
    } catch (e) {
      lastError = e;
      if (o.on) throw e;
      // Show the backend's own reason (e.g. AUTH_REQUIRED: Not logged in), not the wrapper code.
      const a = e.attempts?.[0];
      info(`  ${model.replace(/^@/, "")} could not continue: ${a?.code ?? e.code ?? "error"}${a?.reason ? `: ${a.reason}` : ""}${(a?.hint ?? e.hint) ? `\n    hint: ${a?.hint ?? e.hint}` : ""}`);
    }
  }
  throw lastError;
}

/** `cli-baton run`: one prompt (optionally in a session and in agent mode), streamed. */
export async function runPrompt(gw, { prompt, model = "best", sessionId, agent = false, cwd, verify, json = false, out = process.stdout, info = (s) => process.stderr.write(`${s}\n`) }) {
  if (!prompt) throw new GatewayError('usage: cli-baton run "<prompt>" [--model best] [--session id] [--agent] [--verify "npm test"]', { code: "INVALID_REQUEST" });
  const opts = { ...(sessionId ? { sessionId } : {}), ...(agent ? { mode: "agent", cwd } : {}), ...(verify ? { verify } : {}) };
  if (json) {
    const r = await gw.run(model, prompt, opts);
    out.write(`${JSON.stringify({ text: r.text, target: r.target, usage: r.usage, handoff: r.handoff ?? null, sessionId: sessionId ?? null })}\n`);
    return r;
  }
  const r = await streamTurn(gw, model, prompt, opts, out);
  info(`— ${r?.target ?? model}${r?.handoff ? `, continued from ${r.handoff.from}` : ""}${sessionId ? ` · session ${sessionId}` : ""}`);
  return r;
}

/** The cli-baton session that recorded this native session id (from an agent it ran), if any. */
export function ownerSession(gw, nativeId) {
  if (!nativeId) return null;
  for (const { id } of gw.sessionStore.list()) {
    try { if (Object.values(gw.sessionStore.load(id).natives).includes(String(nativeId))) return id; } catch { /* unreadable session: skip */ }
  }
  return null;
}
