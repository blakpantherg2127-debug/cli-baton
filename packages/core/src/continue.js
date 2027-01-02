// `cli-baton continue`: pick up an agent's latest session for this folder (`PICKED_UP`) on another
// agent, in the same repo. In a terminal it opens that agent's own interactive UI with the handoff
// loaded; with --print it runs one headless agent turn and streams it. `cli-baton run`: one prompt
// with failover.
import { passOn, passedOnLine } from "./pass-on.js";
import { many } from "./words.js";
import { join, dirname, basename, resolve } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync, statSync, existsSync } from "node:fs";
import { PICKED_UP, adapterOf, sessionLog, latestSession, claudeProjectsDir, codexSessionsDir, claudeSlug, folderKey } from "./locate.js";
import { GatewayError } from "./errors.js";
import { unknownNote } from "./spec.js";
import { FROM_LOG } from "./agent-logs.js";
import { OPENCODE_GOES_ON, openCodeDbSessions, exportFileFromDb, openCodeWaits, openCodeWalls } from "./opencode-db.js";
import { geminiWalls } from "./gemini-sessions.js";
import { piWalls } from "./pi-sessions.js";
import { agyActivityMs, peopleSessions, pickAgySession } from "./acp-sessions.js";
import { agyRecords, agySessions, agyWall } from "./agy-store.js";
import { agyBin } from "./adapters/agy.js";
import { readLineage, writeLineage, writeHandoffFiles, firstMessage, scopeText, scopeLine, interactiveCommand, runInteractive, INTERACTIVE } from "./interactive.js";
import { SELF } from "./self.js";
import { inGit, workFolder, needsGitWords } from "./project-folder.js";
import { wallInLog } from "./watch.js";
import { STOPPED_WITHIN_MS } from "./stopped-sessions.js";
import { restartsItself } from "./wall.js";
import { trackRecordFor, taskKind } from "./track-record.js";
import { tierRank } from "./tiers.js";
import { composeBrief, withBrief, briefLine, cachedReading } from "./brief.js";
import { inferVerify } from "./infer-verify.js";
import { applyModelOrder, readModelOrder } from "./model-order.js";

const MAX_AUTO_SWITCHES = 3;
// Errors that mean "this agent can't go on right now" rather than "this request is wrong".
const SWITCHABLE = new Set(["quota", "transient", "timeout"]);

const TOOL_NAMES = PICKED_UP, ANY = Object.values(PICKED_UP);
// Agents that work best for continuing a coding task, in order. Anything else agent-capable follows.
// Antigravity, on its own plan, before Gemini CLI, on a key that costs by the token or has a small daily quota (D-397).
const PREFERENCE = ["codex", "claude", "agy", "gemini-cli", "acp"];
const HANDOFF_MESSAGE = /^Read \.clibaton\/handoff\.md first/;

/**
 * Ready targets that can carry on the work, other than the tool the session came from, best
 * first. Headless needs agent mode; opening an agent's own UI (interactive) needs only that UI. `resting`: also those at
 * their limit or not ready just now, each in its place.
 */
export function continuationTargets(gw, fromTool, { interactive = false, resting = false } = {}) {
  const rank = (a) => { const i = PREFERENCE.indexOf(a); return i < 0 ? PREFERENCE.length : i; };
  const named = new Set(readModelOrder(gw)?.order ?? []);
  const ids = gw.status().targets
    // Experimental agents (D-181) are used only when named: with --on, or in the user's own order (D-182).
    .filter((t) => !gw.config.targets[t.target]?.tags?.includes("experimental") || named.has(t.target))
    .filter((t) => (resting || t.state === "ready") && (t.capabilities?.agentMode || (interactive && INTERACTIVE[gw.config.targets[t.target]?.adapter])) && gw.config.targets[t.target]?.adapter !== adapterOf(fromTool))
    // Agent first, then its model: the one the user set in that CLI, else the best (D-182).
    .sort((a, b) => rank(gw.config.targets[a.target].adapter) - rank(gw.config.targets[b.target].adapter) || tierRank(gw, a.target) - tierRank(gw, b.target))
    .map((t) => t.target);
  // The user's own order and skips (`cli-baton models`) come first (D-182).
  return applyModelOrder(gw, ids);
}

/**
 * Orders ready targets by each agent's track record on this kind of task (best first), when there
 * is enough evidence. Returns the targets unchanged otherwise.
 */
export function learnedOrder(gw, targets, { goal, cwd, info } = {}) {
  if (targets.length < 2) return targets;
  const r = trackRecordFor(gw).rank(taskKind(goal, cwd), targets.map((t) => ({ target: t, agent: gw.config.targets[t]?.adapter ?? t })));
  if (r.reason) info?.(`(${r.reason}; ${r.order[0]} first)`);
  return r.order;
}

/** The wall an interactive agent hit in its own log after `since`, or null. */
function wallAfter(tool, cwd, env, since) {
  if (tool === "agy") { const s = agySessions(env, { since: since - 5000 }).find((x) => x.person && sameFolder(x.cwd, cwd)); return s ? agyWall(s) : null; }
  if (tool === "opencode") return openCodeWalls(env, { since: since - 5000 }).find((w) => w.ts >= since - 5000 && sameFolder(w.cwd, cwd)) ?? null;
  if (tool === "pi" || tool === "gemini") return (tool === "pi" ? piWalls : geminiWalls)(env, { since: since - 5000 }).find((w) => w.ts >= since - 5000 && sameFolder(w.cwd, cwd)) ?? null;
  if (tool !== "claude" && tool !== "codex") return null;
  const log = latestSession(cwd, { from: tool, env });
  if (!log || log.mtime < since - 5000) return null;
  return wallInLog(log.file, tool, since);
}

/** Cools every target of an agent until its reset (an hour when the log gave none). */
function coolAgent(gw, tool, wall, now = Date.now()) {
  const until = wall.until && wall.until > now ? wall.until : now + 3600000;
  const ids = Object.entries(gw.config.targets).filter(([, t]) => t.adapter === adapterOf(tool)).map(([id]) => id);
  for (const id of ids) gw.state.setCooldown([id], { until, cls: "quota", code: "QUOTA_LIMIT", reason: wall.reason, provider: gw.config.targets[id].provider });
  return until;
}

/** `--on codex` may name a target id or an agent (adapter); returns matching target ids. */
export function resolveOn(gw, on) {
  const name = on.replace(/^@/, "");
  if (gw.config.targets[name]) return [name];
  const byAdapter = Object.entries(gw.config.targets).filter(([, t]) => t.adapter === adapterOf(name)).map(([id]) => id);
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
  const base = String(file).replace(/^.*[\\/]/, "").replace(/\.(?:jsonl|db)$/, "");
  return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(base)?.[1] ?? base;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/**
 * The session id of a log passed with --file. A copy of a log is often renamed ("session-copy.jsonl"),
 * so when the name has no id, the id the tool wrote inside the log is used (D-154): the
 * first "sessionId" of a Claude log, the session_meta id of a Codex rollout.
 */
export function sessionIdOfLog(file, tool) {
  const byName = sessionIdOfFile(file);
  if (UUID.test(byName)) return byName;
  let head = "";
  try { head = readFileSync(file, "utf8").slice(0, 256 * 1024); } catch { return byName; }
  // Pi's session header and an OpenCode export carry their ids in the first lines (D-181).
  if (tool === "pi") return /^\s*\{[^\n]*"type"\s*:\s*"session"[^\n]*"id"\s*:\s*"([^"]{1,128})"/.exec(head)?.[1] ?? byName;
  if (tool === "opencode") { try { const j = JSON.parse(readFileSync(file, "utf8")); return String((j?.data ?? j)?.info?.id ?? byName); } catch { return byName; } }
  const m = tool === "codex"
    ? /"type"\s*:\s*"session_meta"[\s\S]*?"(?:id|session_id)"\s*:\s*"([0-9a-f-]{36})"/i.exec(head)
    : /"sessionId"\s*:\s*"([0-9a-f-]{36})"/i.exec(head);
  return m?.[1] ?? byName;
}

/** A readable cli-baton id for an imported log: the tool and the start of its id, never a cut-off word. */
export function importedId(tool, sourceId) {
  const raw = String(sourceId ?? "");
  const clean = raw.replace(/[^A-Za-z0-9_-]/g, "");
  const part = UUID.test(raw) ? clean.slice(0, 8) : clean.slice(0, 24).replace(/[-_]+$/, "");
  return `${tool}-${part || "session"}`;
}

/**
 * Antigravity's newest session in a folder, if it is newer than `after`: one a person used there, or one of cli-baton's
 * own. `programs`: else a program's call of agy, when asked for Antigravity by name, and none that looks scheduled.
 */
function newestAgy(gw, sessions, cwd, { after = 0, programs = false } = {}) {
  const here = sessions.filter((s) => s.at > after && sameFolder(s.cwd, cwd));
  let pick = here.find((s) => s.person);
  const newer = here.filter((s) => !s.person && s.at > (pick?.at ?? 0));
  if (newer.length) { const own = ownNatives(gw); pick = newer.find((s) => own.has(s.id)) ?? pick; }
  if (!pick && programs) pick = peopleSessions(here.map((s) => ({ ...s, title: s.preview ?? s.title })))[0];
  const records = pick ? agyRecords(pick.file, { cwd }) : [];
  return records.length ? { tool: "agy", file: pick.file, id: pick.id, mtime: pick.at, records } : null;
}

/** An agent's log as cli-baton records, Antigravity's from its own files (D-398). */
const recordsOf = (tool, file, cwd) => (tool === "agy" ? agyRecords(file, { cwd }) : FROM_LOG[tool](readFileSync(file, "utf8")));
const sameFolder = (a, b) => Boolean(a && b) && folderKey(a) === folderKey(b);

/**
 * Where the work of a session stopped in a folder without git belongs, when that isn't the folder itself
 * (D-260): { cwd, tool, file }, or null.
 */
export function pickupFolder(cwd, { from = null, file = null, env = process.env } = {}) {
  if (inGit(cwd)) return null;
  const s = file ? { tool: from, file } : latestSession(cwd, { from: from ?? undefined, env });
  if (!s || !PICKED_UP[s.tool]) return null;
  let edited;
  try { edited = recordsOf(s.tool, s.tool === "claude" ? sessionLog(s.file) : s.file).filter((r) => r.type === "file" && r.path).map((r) => String(r.path)); } catch { return null; }
  const { folder, several } = workFolder(cwd, edited);
  if (several.length) throw new GatewayError(`that session worked on ${several.length} git projects in ${cwd} (${several.map((d) => basename(d)).join(", ")})`, { code: "INVALID_REQUEST", hint: "A relay finishes work in one project. Carry on yourself with `cli-baton continue`, or run a relay in each project's own folder." });
  return folder === cwd ? null : { cwd: folder, tool: s.tool, file: s.file };
}

/**
 * Where a relay can finish a stopped session: { cwd }, or { why, hint } when its folder has no git (D-295).
 * For the watcher and the dashboard, which must not start one that can only refuse.
 */
export function relayPlace(cwd, o = {}) {
  if (inGit(cwd)) return { cwd };
  try { const to = pickupFolder(cwd, o); if (to) return { cwd: to.cwd }; } catch (e) { return { why: e.message, hint: e.hint ?? null }; }
  const w = needsGitWords(cwd);
  // Told in a notification or on the dashboard: nothing was run that could be run again.
  return { why: w.message, hint: w.hint.replace(" Then run this again.", ""), noGit: true };
}

const PAUSE_MS = 30 * 60000;
/** When a session was at work, by the times in its log: back from its last record to the last pause of half an hour, or null. */
export function lastStretch(text) {
  const at = [...String(text).matchAll(/"timestamp":\s*"([^"]{10,40})"/g)].map((m) => Date.parse(m[1])).filter(Number.isFinite).sort((a, b) => a - b);
  if (!at.length) return null;
  let i = at.length - 1;
  while (i > 0 && at[i] - at[i - 1] < PAUSE_MS) i--;
  return { from: at[i], to: at.at(-1) };
}

/** An agent still open at its limit may go on with the same task at the reset: said at the pickup, or two agents end up on the same files. */
function goesOnItself(source, { cwd, env, relay }, now = Date.now()) {
  if (source.tool === "opencode") return openCodeWaits(env, source.id) ? ` ${OPENCODE_GOES_ON}` : "";
  const w = source.tool === "claude" ? wallInLog(source.file, "claude") : null;
  return w?.until > now && source.mtime - w.ts <= STOPPED_WITHIN_MS && restartsItself({ cwd, env, relay })
    ? " If Claude Code is still open, it goes on by itself when the limit resets: close it first." : "";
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
    if (!PICKED_UP[o.from]) throw new GatewayError(`--file needs --from ${Object.keys(PICKED_UP).join("|")}`, { code: "INVALID_REQUEST" });
    const file = o.from === "claude" ? sessionLog(o.file) : o.file;
    const records = o.from === "agy" ? agyRecords(file, { cwd: o.cwd }) : null;
    if (records && !records.length) throw new GatewayError(`there is no Antigravity conversation cli-baton can read in ${file}`, { code: "INVALID_REQUEST", hint: "Run `cli-baton continue --from agy` in the project's folder: it takes your newest Antigravity session there." });
    source = { tool: o.from, file, id: o.from === "agy" ? sessionIdOfFile(file) : sessionIdOfLog(file, o.from), mtime: records ? Date.parse(records.at(-1).ts) : statSync(file).mtimeMs, ...(records ? { records } : {}) };
  } else {
    source = o.from === "agy" ? null : latestSession(o.cwd, { from: o.from, env });
    // OpenCode Desktop keeps its sessions in its own database, not in files (D-183).
    if (!o.from || o.from === "opencode") {
      const oc = (await openCodeDbSessions(o.cwd, env).catch(() => []))[0];
      if (oc && oc.mtime > (source?.mtime ?? 0)) {
        const file = await exportFileFromDb(oc.id, env, join(gw.workDir ?? tmpdir(), "opencode")).catch(() => null);
        if (file) source = { tool: "opencode", file, id: oc.id, mtime: oc.mtime };
      }
    }
    // Antigravity's app and its terminal version, from their own files (D-398).
    const ofAgy = o.from === "agy" || !o.from ? agySessions(env) : [];
    source = newestAgy(gw, ofAgy, o.cwd, { after: source?.mtime ?? 0, programs: o.from === "agy" }) ?? source;
    // Files of another shape: asked over ACP, only when it may hold the newest session (one stat call decides).
    const agy = !ofAgy.length && (o.from === "agy" || !o.from) ? agyBin(env) : null;
    if (agy && (o.from === "agy" || agyActivityMs(env) > (source?.mtime ?? 0))) {
      // One agy process lists and, only if this session isn't imported yet, replays it.
      const known = (s) => !o.fresh && (ownerSession(gw, s.id) || gw.sessionStore.exists(`agy-${String(s.id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8)}`));
      const a = await pickAgySession({ bin: agy, env, cwd: o.cwd, since: source?.mtime ?? 0, wantRecords: (s) => !known(s) }).catch(() => null);
      if (a) source = { ...a.source, records: a.records };
    }
    // Run from a subfolder of the project (found for real: `continue` in C:\PS5\core found nothing,
    // with a Claude Code session for C:\PS5): the agent logs are filed under the folder it started in,
    // so the folders above, up to the repository's root, are looked in too (D-216).
    // Outside a repository nothing is looked in above the folder: a session for some folder that
    // merely contains this one isn't this project's (the suite caught that).
    let root = o.cwd;
    while (!existsSync(join(root, ".git")) && dirname(root) !== root) root = dirname(root);
    if (!source && existsSync(join(root, ".git")) && root !== o.cwd) {
      for (let dir = dirname(o.cwd); ; dir = dirname(dir)) {
        const log = o.from === "agy" ? null : latestSession(dir, { from: o.from, env });
        const up = newestAgy(gw, ofAgy, dir, { after: log?.mtime ?? 0 }) ?? log;
        if (up) { source = { ...up, foundFor: dir }; break; }
        if (dir === root || dirname(dir) === dir) break;
      }
    }
    if (!source) {
      throw new GatewayError(`no ${o.from ? TOOL_NAMES[o.from] : `${ANY.slice(0, -1).join(", ")} or ${ANY.at(-1)}`} session found for ${o.cwd}`, {
        code: "INVALID_REQUEST",
        hint: `cli-baton looked in ${join(claudeProjectsDir(env), claudeSlug(o.cwd))}, ${codexSessionsDir(env)} and where Antigravity, Gemini CLI, OpenCode and Pi keep theirs. Run it from the folder where you used the agent, or pass --file <log> --from claude|codex|gemini|opencode|pi.`
      });
    }
  }
  // File times can trail the clock by a few ms (coarse filesystem timestamps on Linux), so allow
  // the same 5 s of slack the turn filter uses.
  const lin = o.fresh || !source.file ? null : readLineage(gw);
  if (lin && lin.tool === source.tool && source.mtime >= lin.launchedAt - 5000 && gw.sessionStore.exists(lin.sessionId)) {
    const since = Math.max(lin.launchedAt - 5000, lin.mergedUpTo?.[source.id] ?? 0);
    const turns = (source.records ?? FROM_LOG[source.tool](readFileSync(source.file, "utf8")))
      .filter((r) => r.type === "turn" && r.ts && Date.parse(r.ts) > since)
      // Our launch message is boilerplate; the user's own "next step" inside it is history.
      .map((r) => (r.role === "user" && HANDOFF_MESSAGE.test(r.text ?? "") ? { ...r, text: (/Next step from me: ([\s\S]*)$/.exec(r.text)?.[1] ?? "").trim() } : r))
      .filter((r) => r.text);
    if (turns.length) {
      gw.sessionStore.append(lin.sessionId, ...turns, { type: "native", actor: { tool: source.tool }, id: String(source.id) });
      lin.mergedUpTo = { ...lin.mergedUpTo, [source.id]: Math.max(...turns.map((t) => Date.parse(t.ts))) };
      writeLineage(gw, lin);
    }
    const came = await passOn(gw, lin.sessionId, source, { cwd: o.cwd, env }).catch(() => null);
    return { id: lin.sessionId, source, owner: lin.sessionId, session: gw.sessionStore.load(lin.sessionId), switchFrom: source.tool, merged: turns.length,
      message: `Merged ${many(turns.length, "new turn")} from your ${TOOL_NAMES[source.tool]} session into cli-baton session ${lin.sessionId}.${came ? passedOnLine(came) : ""}${goesOnItself(source, { ...o, env })}` };
  }
  const owner = o.fresh ? null : ownerSession(gw, source.id);
  // A session imported earlier is continued under its id, but it is still the tool's session: the
  // next turn moves to another agent (switchFrom below), it doesn't "stay" as with our own runs.
  const prior = owner || o.fresh ? null : importedSession(gw, source.id);
  const id = owner ?? prior ?? importedId(source.tool, source.id);
  if (o.fresh && gw.sessionStore.exists(id)) gw.sessions.delete(id);
  // An earlier import that read no turn at all (an empty or unreadable log) is read again from scratch:
  // its "read up to" mark would hide everything the log holds now (found on a test log, D-217).
  else if (!owner && gw.sessionStore.exists(id) && !gw.sessionStore.records(id).some((r) => r.type === "turn")) gw.sessions.delete(id);
  let message;
  if (owner) message = `Continuing cli-baton session ${id} (the latest ${TOOL_NAMES[source.tool]} log came from cli-baton's last run).`;
  else if (gw.sessionStore.exists(id)) {
    const added = refreshImport(gw, id, source);
    message = added
      ? `Continuing cli-baton session ${id}, with ${many(added, "new turn")} from your ${TOOL_NAMES[source.tool]} session since it was imported.`
      : `Continuing cli-baton session ${id} (already imported; nothing new in the ${TOOL_NAMES[source.tool]} log since).`;
  }
  else {
    const r = source.tool === "agy"
      ? gw.sessions.import(source.records.map((x, i) => JSON.stringify(i === 0 ? { ...x, id } : x)).join("\n"), { id })
      : gw.sessions.import(readFileSync(source.file, "utf8"), { from: source.tool, id });
    // Count turns, not stored records (a header and a native-resume record come with them), so the
    // number matches what the person sees in their agent.
    const turns = gw.sessions.records(r.id ?? id).filter((x) => x.type === "turn").length;
    message = `Imported your ${TOOL_NAMES[source.tool]} session from ${new Date(source.mtime).toLocaleString()} (${turns} turn${turns === 1 ? "" : "s"}) as ${id}.`;
    if (r.damagedLines) message += ` ${many(r.damagedLines, "damaged line")} of your log (a crash mid-write leaves these) were read past; the log itself is unchanged.`;
    // A kind of record cli-baton doesn't know yet (the vendor changed its format): said once, by name (D-163).
    const unknown = unknownNote(source.tool === "agy" ? source.records.unknownRecords : r.unknownRecords);
    if (unknown) message += ` ${unknown}; the rest was imported.`;
  }
  // What came with the session besides its words (D-304). Never a reason not to carry on.
  const came = await passOn(gw, id, source, { cwd: o.cwd, env }).catch((e) => ({ failed: e.message }));
  message += came.failed ? ` The pictures and files of that session could not be copied (${came.failed}).` : passedOnLine(came);
  // Imported from a tool: continue on a different agent. Our own headless session: stay with the
  // agent that was doing the work while it is ready.
  if (source.foundFor) message += ` (It was started in ${source.foundFor}, the project this folder is part of.)`;
  if (!owner) message += goesOnItself(source, { ...o, env });
  return { id, source, owner, session: gw.sessionStore.load(id), message, switchFrom: owner ? null : source.tool };
}

/**
 * The brief for continuing on `tool` (D-177): the free part, and a reading of the goal only when a
 * relay already made one (continuing makes no call of its own). null with --no-brief.
 */
export async function continueBrief(gw, id, o, tool, fromTool) {
  if (o.brief === "off" || o.brief === false) return null;
  const h = await gw.sessions.handoff(id, { cwd: o.cwd });
  const found = o.verify ? null : inferVerify({ cwd: o.cwd, records: gw.sessionStore.records(id), tool: fromTool });
  const goal = h.sections.goal ?? "";
  return composeBrief({ cwd: o.cwd, goal, texts: [h.sections.latest ?? ""], files: h.sections.files ?? [], verify: o.verify ?? found?.command ?? null,
    verifyFrom: o.verify ? null : found?.why ?? null, tool, handoff: h.sections, handoffText: h.text }, o.brief === "free" ? null : cachedReading(gw, goal));
}

const NONE_READY = (from) => new GatewayError(`no other agent is ready to continue a ${TOOL_NAMES[from] ?? from} session`, {
  code: "ALL_TARGETS_UNAVAILABLE",
  hint: `Install and sign in to another agent (codex, claude or agy; gemini, opencode or pi with a key), then run \`${SELF} detect\`. \`${SELF} status\` shows which ones are cooling down.`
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
    const h = await gw.sessions.handoff(id, { cwd: o.cwd });
    out.write(`${h.text}\n`);
    return { id, shown: true, turns: session.turns.length };
  }
  if (!o.prompt || o.keepGoing) info(scopeLine(o.keepGoing));
  const last = owner && !switchFrom ? session.lastTarget : null;
  const goal = session.turns.find((t) => t.role === "user")?.text ?? "";
  const learned = (list) => (o.on ? list : learnedOrder(gw, list, { goal, cwd: o.cwd, info }));
  const ready = o.on ? resolveOn(gw, o.on) : learned(continuationTargets(gw, switchFrom, { interactive: Boolean(o.interactive) }));
  let ordered = last && ready.includes(last) ? [last, ...ready.filter((t) => t !== last)] : ready;
  if (!ordered.length) throw NONE_READY(source.tool);
  // One turn that may only read: an agent that can't be held to that (Antigravity) is asked last, and then says why not.
  if (!o.interactive && !o.allowEdits && !o.on) {
    const edits = new Set(gw.status().targets.filter((t) => t.capabilities?.readOnlyAgent === false).map((t) => t.target));
    ordered = [...ordered.filter((t) => !edits.has(t)), ...ordered.filter((t) => edits.has(t))];
  }

  if (o.interactive) {
    // Opens the agent's own UI. If it stops at its usage limit (read from its own log when you
    // leave it), the next agent opens with the handoff, with no command from you.
    let order = ordered, fromName = TOOL_NAMES[source.tool], next = o.prompt, switches = 0;
    for (;;) {
      const pick = order.map((t) => interactiveCommand(gw, t, firstMessage(next, { keepGoing: o.keepGoing }))).find(Boolean);
      if (!pick) {
        throw new GatewayError(`none of the ready agents (${order.join(", ")}) has an interactive UI cli-baton can open`, { code: "ALL_TARGETS_UNAVAILABLE", hint: `Use --print to continue headless, or install one of: ${Object.values(INTERACTIVE).map((x) => x.name).join(", ")}.` });
      }
      const brief = await continueBrief(gw, id, o, pick.tool, source.tool).catch(() => null);
      const files = await writeHandoffFiles(gw, id, { fromName, cwd: o.cwd, tool: pick.tool, brief: brief?.text });
      if (brief?.text) info(briefLine(brief));
      const launchedAt = Date.now();
      writeLineage(gw, { sessionId: id, tool: pick.tool, target: pick.target, launchedAt, mergedUpTo: {} });
      info(`Opening ${pick.name} with the handoff (${files.turns} earlier turns: .clibaton/handoff.md, full conversation in .clibaton/transcript.md).\nWork there as usual. When you leave it, or it hits a limit, run \`${SELF} continue\` again to carry on elsewhere.\n`);
      const r = await runInteractive(pick, { cwd: o.cwd, env: gw.env, spawnFn: o.spawnFn });
      if (r.error) throw new GatewayError(`could not open ${pick.name}: ${r.error.message}`, { code: "CLI_NOT_FOUND" });
      const wall = o.autoSwitch === false ? null : wallAfter(pick.tool, o.cwd, o.env ?? gw.env ?? process.env, launchedAt);
      if (!wall) {
        info(`\n${pick.name} closed. Session ${id} continues: run \`${SELF} continue\` to pick it up on another agent.`);
        return { id, target: pick.target, interactive: true, exitCode: r.code, switches };
      }
      const until = coolAgent(gw, pick.tool, wall);
      // What was done there joins the history before the next agent reads the handoff.
      const merged = await pickUp(gw, { ...o, from: pick.tool, file: undefined, fresh: false });
      order = learned(continuationTargets(gw, pick.tool, { interactive: true }));
      const when = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      if (++switches > MAX_AUTO_SWITCHES || !order.length) {
        info(`\n${pick.name} hit its usage limit (resets ${when}). ${order.length ? `Stopped switching after ${MAX_AUTO_SWITCHES} limits in a row.` : "No other agent is ready."} Session ${merged.id} continues: run \`${SELF} continue\` later, or \`${SELF} relay --pickup --verify "<tests>"\` to finish it unattended.`);
        return { id, target: pick.target, interactive: true, exitCode: r.code, switches: switches - 1, wall: true };
      }
      info(`\n${pick.name} hit its usage limit (resets ${when}). Carrying on with the next agent and the handoff, no command needed.`);
      o.notify?.({ title: `cli-baton: ${pick.name} hit its limit`, message: `Continuing on another agent (resets ${when}).` });
      fromName = pick.name;
      next = undefined; // the user's next step is already in the history
    }
  }

  const prompt = o.prompt ? `${o.prompt}${o.keepGoing ? `\n\n${scopeText(true)}` : ""}` : `Continue the task where we left off. Check the current state of the repo first. ${scopeText(o.keepGoing)}`;
  let lastError;
  for (const target of ordered) {
    const model = `@${target}`;
    try {
      info(`Continuing on ${target} in ${o.cwd} …\n`);
      const brief = await continueBrief(gw, id, o, gw.config.targets[target]?.adapter, source.tool).catch(() => null);
      if (brief?.text) info(briefLine(brief));
      const r = await streamTurn(gw, model, withBrief(prompt, brief), { sessionId: id, mode: "agent", cwd: o.cwd, ...(o.verify ? { verify: o.verify } : {}), ...(o.allowEdits ? { allowEdits: true } : {}) }, out);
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

/**
 * `cli-baton run`: one prompt (optionally in a session and in agent mode), streamed. When the agent
 * answering hits its usage limit (or times out) mid-answer, the next ready agent picks it up with
 * what was already written, with no command from you; `switchOnLimit: false` turns that off.
 */
export async function runPrompt(gw, { prompt, model = "best", sessionId, agent = false, allowEdits = false, cwd, verify, json = false, switchOnLimit = true, out = process.stdout, info = (s) => process.stderr.write(`${s}\n`) }) {
  if (!prompt) throw new GatewayError('usage: cli-baton run "<prompt>" [--model best] [--session id] [--agent [--allow-edits]] [--verify "npm test"]', { code: "INVALID_REQUEST" });
  const opts = { ...(sessionId ? { sessionId } : {}), ...(agent ? { mode: "agent", cwd, ...(allowEdits ? { allowEdits: true } : {}) } : {}), ...(verify ? { verify } : {}) };
  let current = model, text = prompt, partial = "";
  for (let switches = 0; ; switches++) {
    try {
      if (json) {
        const r = await gw.run(current, text, opts);
        out.write(`${JSON.stringify({ text: `${partial}${r.text}`, target: r.target, usage: r.usage, handoff: r.handoff ?? null, sessionId: sessionId ?? null, ...(switches ? { switches } : {}) })}\n`);
        return r;
      }
      let wrote = "";
      const r = await streamTurn(gw, current, text, opts, { write: (x) => { wrote += x; out.write(x); } }).catch((e) => { e.partialText ??= wrote; throw e; });
      info(`— ${r?.target ?? current}${r?.handoff ? `, continued from ${r.handoff.from}` : ""}${switches ? ` (after ${switches} switch${switches > 1 ? "es" : ""})` : ""}${sessionId ? ` · session ${sessionId}` : ""}`);
      return r;
    } catch (e) {
      const failed = [...(e.attempts ?? [])].reverse().find((a) => a.outcome === "error");
      const stopped = failed?.target ?? e.target;
      if (!switchOnLimit || switches >= MAX_AUTO_SWITCHES || !SWITCHABLE.has(failed?.cls) || !stopped) throw e;
      // The alias skips the agent that just stopped; a single named agent hands over to the best other one.
      const others = gw.status().targets.filter((t) => t.state === "ready" && t.target !== stopped && (!agent || t.capabilities?.agentMode));
      if (!others.length) throw e;
      const resolved = (() => { try { return gw.resolveModel(current).targets; } catch { return []; } })();
      if (!resolved.some((t) => t !== stopped && others.some((x) => x.target === t))) current = `@${others[0].target}`;
      if (e.partialText) partial += e.partialText;
      info(`\n↪ ${stopped} stopped (${failed.code ?? failed.cls}${failed.until ? `, resets ${new Date(failed.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}); ${current.startsWith("@") ? current.slice(1) : "the next agent"} carries on.`);
      text = partial
        ? `${prompt}\n\n(Another agent started this answer and was cut off. Continue exactly where it stopped, without repeating it. What it wrote so far:)\n${partial.slice(-20000)}`
        : prompt;
    }
  }
}

const tsMs = (ts) => (typeof ts === "number" ? ts : Date.parse(ts));

/**
 * Appends what a tool's log gained since cli-baton imported it to the imported session, and returns
 * how many turns that was. Without it, a session imported earlier (by `continue --show`, say) would
 * miss what the user told the tool afterwards, such as a correction, until --fresh re-read the log.
 * The import's native record (the tool's own session id, no target) marks how far the log was read.
 */
export function refreshImport(gw, id, source) {
  if (!source?.file || !PICKED_UP[source.tool]) return 0;
  const marks = gw.sessionStore.records(id)
    .filter((r) => r.type === "native" && !r.actor?.target && r.actor?.tool === source.tool && Number.isFinite(tsMs(r.ts)));
  if (!marks.length) return 0;
  const since = Math.max(...marks.map((r) => tsMs(r.ts)));
  let records;
  try { records = source.records ?? recordsOf(source.tool, source.file); } catch { return 0; }
  const fresh = records.filter((r) => ["turn", "note", "workspace", "command"].includes(r.type) && r.ts && tsMs(r.ts) > since);
  if (!fresh.length) return 0;
  const upTo = new Date(Math.max(...fresh.map((r) => tsMs(r.ts)))).toISOString();
  // The new mark repeats the import's own record (same id and kind), so nothing else about the session changes.
  const mark = marks.at(-1);
  gw.sessionStore.append(id, ...fresh, { type: "native", ts: upTo, actor: { tool: source.tool }, id: String(mark.id), kind: mark.kind ?? "session" });
  return fresh.filter((r) => r.type === "turn").length;
}

/** The cli-baton session that imported this tool session id earlier, if any. */
export function importedSession(gw, sourceId) {
  if (!sourceId) return null;
  for (const { id } of gw.sessionStore.list()) {
    try { if (Object.values(gw.sessionStore.load(id).sources ?? {}).includes(String(sourceId))) return id; } catch { /* unreadable session: skip */ }
  }
  return null;
}

/** Every native session id of an agent cli-baton ran itself. */
function ownNatives(gw) {
  const out = new Set();
  for (const { id } of gw.sessionStore.list()) { try { for (const n of Object.values(gw.sessionStore.load(id).natives)) out.add(String(n)); } catch { /* unreadable session: skip */ } }
  return out;
}

/** The cli-baton session that recorded this native session id (from an agent it ran), if any. */
export function ownerSession(gw, nativeId) {
  if (!nativeId) return null;
  for (const { id } of gw.sessionStore.list()) {
    try { if (Object.values(gw.sessionStore.load(id).natives).includes(String(nativeId))) return id; } catch { /* unreadable session: skip */ }
  }
  return null;
}

/**
 * What each saved session was for (D-216): newest first, with its turns, how it ended and its first
 * request, so a list says more than ids and kilobytes. A run cli-baton made is labelled as one.
 * @returns {{id:string, updatedAt:number, bytes:number, turns:number, ended:string|null, goal:string}[]}
 */
export function sessionSummaries(gw, { limit = 20 } = {}) {
  const all = gw.sessions.list().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return (limit ? all.slice(0, limit) : all).map((s) => {
    let v = null;
    try { v = gw.sessions.get(s.id); } catch { /* unreadable: listed plainly */ }
    const first = String(v?.notes?.findLast?.((n) => n.kind === "goal")?.text ?? v?.meta?.goal ?? v?.turns?.find((t) => t.role === "user")?.text ?? "").replace(/\s+/g, " ").trim();
    const goal = /^#{1,3} (?:System|Brief from cli-baton|Handoff)\b/.test(first) ? "(a cli-baton run)" : first.length > 200 ? `${first.slice(0, 199)}…` : first;
    return { ...s, turns: v?.turns?.length ?? 0, ended: v?.meta?.ended ?? null, goal };
  });
}

