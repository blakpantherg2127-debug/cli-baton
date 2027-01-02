// OpenCode's sessions and its log, laid out as version 1.18.18 writes them, for tests.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const { DatabaseSync } = process.getBuiltinModule?.("node:sqlite") ?? {};
const SCRIPT = [{ permission: "question", pattern: "*", action: "deny" }, { permission: "plan_enter", pattern: "*", action: "deny" }];
let n = 0;

/**
 * Adds to (or begins) a session under `<home>/data/opencode`. `steps`, in order: { at, asked }, { at, said } (an
 * answer that ended), { at, edited: file }, { at, refused: { message, statusCode, responseHeaders, responseBody } }
 * (OpenCode gave up), { at, waits: "what its log says" } (an answer that hasn't come), { at, writing } (it comes after
 * all, and isn't done) and { at, stopped: true } (the person pressed Esc: an answer that never began then ends without an
 * error). `script`: begun by a program with `opencode run`. `helperOf`: a helper agent's session.
 */
export function addSession(home, { id, cwd, title = "A task", script = false, helperOf = null, model = "opencode/glm-5", steps = [] }) {
  const dir = join(home, "data", "opencode");
  mkdirSync(join(dir, "log"), { recursive: true });
  const db = new DatabaseSync(join(dir, "opencode.db")), [providerID, modelID] = [model.split("/")[0], model.split("/").slice(1).join("/")];
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT, permission TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
    CREATE TABLE IF NOT EXISTS message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE IF NOT EXISTS part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);`);
  // The session's own time moves when you ask and when an answer ends well, not while one is being written or refused.
  const first = steps[0]?.at ?? Date.now(), last = steps.findLast((s) => s.asked || s.said)?.at ?? 0;
  db.prepare("INSERT INTO session VALUES (?,?,?,?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET time_updated = MAX(time_updated, ?)").run(id, helperOf, String(cwd).replace(/\\/g, "/"), title, script ? JSON.stringify(SCRIPT) : null, first, last || first, last);
  const message = (at, data) => { const m = `msg_${String(++n).padStart(6, "0")}`; db.prepare("INSERT INTO message VALUES (?,?,?,?,?)").run(m, id, at, at, JSON.stringify(data)); return m; };
  const part = (m, at, data) => db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)").run(`prt_${String(++n).padStart(6, "0")}`, m, id, at, at, JSON.stringify(data));
  const answer = (at, more = {}) => ({ role: "assistant", providerID, modelID, mode: "build", agent: "build", cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: at }, ...more });
  const ended = (at) => ({ time: { created: at, completed: at } });
  for (const s of steps) {
    if (s.asked) part(message(s.at, { role: "user", agent: "build", model: { providerID, modelID }, time: { created: s.at } }), s.at, { type: "text", text: s.asked });
    else if (s.said) part(message(s.at, answer(s.at, { ...ended(s.at), finish: "stop" })), s.at, { type: "text", text: s.said });
    else if (s.edited) part(message(s.at, answer(s.at, { ...ended(s.at), finish: "tool-calls" })), s.at, { type: "tool", tool: "write", callID: "c", state: { status: "completed", input: { filePath: s.edited, content: "x" }, output: "", title: s.edited, metadata: {}, time: { start: s.at, end: s.at } } });
    else if (s.refused) message(s.at, answer(s.at, { ...ended(s.at), error: { name: "APIError", data: { isRetryable: false, ...s.refused } } }));
    else if (s.waits) { message(s.at, answer(s.at)); refuse(home, { id, at: s.at + 100, says: s.waits, model }); }
    else {
      const m = db.prepare("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT 1").get(id), d = JSON.parse(m.data);
      if (s.writing) { part(m.id, s.at, { type: "text", text: s.writing }); continue; }
      const began = db.prepare("SELECT 1 FROM part WHERE message_id = ?").get(m.id);
      db.prepare("UPDATE part SET time_updated = ? WHERE message_id = ?").run(s.at, m.id);
      db.prepare("UPDATE message SET data = ?, time_updated = ? WHERE id = ?").run(JSON.stringify({ ...d, time: { ...d.time, completed: s.at }, ...(began ? { error: { name: "MessageAbortedError", data: { message: "Aborted" } } } : {}) }), s.at, m.id);
    }
  }
  db.close();
}

/** The line OpenCode's log gets when a company refuses a request of session `id`. */
export function refuse(home, { id, at, says, model = "opencode/glm-5", small = false }) {
  const [providerID, modelID] = [model.split("/")[0], model.split("/").slice(1).join("/")];
  appendFileSync(join(home, "data", "opencode", "log", "opencode.log"), `timestamp=${new Date(at).toISOString()} level=ERROR run=8d48f22f message="stream error" providerID=${providerID} modelID=${modelID} session.id=${id} small=${small} agent=${small ? "title" : "build"} mode=primary error.error=${JSON.stringify(`AI_APICallError: ${says}`)}\n`);
}
