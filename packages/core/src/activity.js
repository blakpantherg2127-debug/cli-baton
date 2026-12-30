// What an agent is doing right now (D-364), read from the lines Claude Code and Codex already print while they work
// (stream-json and --json): the file it is changing or reading, the command it runs, and a test count from a
// command's output. No model calls; nothing but what the agents' own output says.
import { parseTestOutput } from "./workspace.js";
import { runsTests } from "./test-commands.js";

const FILE_TOOLS = { Edit: "changing", MultiEdit: "changing", Write: "writing", NotebookEdit: "changing", Read: "reading" };
const short = (s, n = 140) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** A test count from a command's output, or null. */
function testsIn(text) {
  const s = String(text ?? "");
  if (s.length < 8 || !/pass|fail|ok|tests?/i.test(s)) return null;
  const t = parseTestOutput(s.slice(-20000));
  return Number.isFinite(t?.passed) || Number.isFinite(t?.failed) ? { passed: t.passed ?? 0, failed: t.failed ?? 0 } : null;
}
const resultText = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (typeof x === "string" ? x : x?.text ?? "")).join("\n") : "");

/**
 * What one line of an agent's output says it is doing: [{ kind: "file", doing, file } | { kind: "command", command }
 * | { kind: "tests", passed, failed }], often none.
 */
export function activityIn(line, tool, state = { cmds: new Map() }) {
  if (!line || line[0] !== "{") return [];
  let m;
  try { m = JSON.parse(line); } catch { return []; }
  const out = [];
  if (tool === "claude") {
    for (const c of m.type === "assistant" ? m.message?.content ?? [] : []) {
      if (c?.type !== "tool_use") continue;
      const i = c.input ?? {};
      if (FILE_TOOLS[c.name] && (i.file_path || i.notebook_path)) out.push({ kind: "file", doing: FILE_TOOLS[c.name], file: String(i.file_path ?? i.notebook_path) });
      else if (c.name === "Bash" && i.command) {
        out.push({ kind: "command", command: short(i.command) });
        // Kept to tie its output to it: a count is a test run only when the command runs tests.
        if (c.id) { state.cmds.set(c.id, String(i.command)); if (state.cmds.size > 200) state.cmds.delete(state.cmds.keys().next().value); }
      }
    }
    for (const c of m.type === "user" ? m.message?.content ?? [] : []) {
      if (c?.type !== "tool_result") continue;
      const t = testsIn(resultText(c.content));
      if (t) out.push({ kind: "tests", ...t, command: state.cmds.get(c.tool_use_id) ?? null });
    }
  } else if (tool === "codex") {
    const it = m.item ?? m.msg ?? null;
    if (it?.type === "command_execution" && m.type === "item.started" && it.command) out.push({ kind: "command", command: short(it.command) });
    if (it?.type === "command_execution" && m.type === "item.completed") { const t = testsIn(it.aggregated_output); if (t) out.push({ kind: "tests", ...t, command: it.command ? String(it.command) : null }); }
    if (it?.type === "file_change" && m.type === "item.completed") for (const c of it.changes ?? []) if (c?.path) out.push({ kind: "file", doing: c.kind === "add" ? "writing" : "changing", file: String(c.path) });
  }
  return out;
}

/**
 * A test count only when the command that printed it runs tests (D-364): one of its steps is a test command, or it is
 * the relay's own check. A count in a document someone printed with `cat` or found with `grep` is not a test run.
 */
export function testRunOf(a, verify = null) {
  if (a?.kind !== "tests" || !a.command || !runsTests(a.command, verify)) return null;
  return { passed: a.passed, failed: a.failed };
}

/** Calls `on(activity)` for each whole line of output as it arrives; returns the chunk handler. */
export function activityReader(tool, on, next = null) {
  let pending = "";
  const state = { cmds: new Map() };
  return (chunk) => {
    next?.(chunk);
    pending += chunk;
    if (pending.length > 4 * 1024 * 1024) pending = pending.slice(-1024 * 1024); // one huge line: keep reading the rest
    let i;
    while ((i = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, i); pending = pending.slice(i + 1);
      for (const a of activityIn(line, tool, state)) { try { on(a); } catch { /* the reader never stops the agent */ } }
    }
  };
}
