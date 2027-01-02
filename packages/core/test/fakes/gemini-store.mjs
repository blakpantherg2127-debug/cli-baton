// Gemini CLI's session files, laid out as version 0.74.0 writes them, for tests.
import { appendFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const iso = (at) => new Date(at).toISOString();
let n = 0;

/**
 * Begins a session in `<home>/.gemini/tmp`, or adds to it, and returns its file. `typed`: a person's, in its window (a
 * program's `gemini -p` isn't in logs.json, and a limit leaves nothing in its file). `steps`, in order: { at, asked },
 * { at, said }, { at, edited: file }, { at, ran: command }, { at, refused: "Google's words" }, { at, note }, { at, error } (another
 * one its window showed) and { at, back } (taken back to before the last request).
 */
export function geminiSession(home, { id, cwd, typed = true, kind = "main", steps = [], opened = (steps[0]?.at ?? Date.now()) - 6000 }) {
  const dir = join(home, ".gemini", "tmp", basename(cwd)), file = join(dir, "chats", `session-${iso(opened).slice(0, 16).replace(":", "-")}-${id.slice(0, 8)}.jsonl`), log = join(dir, "logs.json");
  const write = (r) => appendFileSync(file, JSON.stringify(r) + "\n"), moved = (at) => write({ $set: { lastUpdated: iso(at) } });
  const add = (at, r, mid = `m${++n}`) => { write({ id: mid, timestamp: iso(at), ...r }); return mid; };
  if (!existsSync(file)) {
    mkdirSync(join(dir, "chats"), { recursive: true });
    writeFileSync(join(dir, ".project_root"), process.platform === "win32" ? String(cwd).toLowerCase() : String(cwd));
    write({ sessionId: id, projectHash: "0".repeat(64), startTime: iso(opened), lastUpdated: iso(opened), kind });
    add(opened + 2, { type: "user", content: [{ text: `<session_context>\nThis is the Gemini CLI. We are setting up the context for our chat.\nThe project's directory is: ${cwd}\n</session_context>` }] });
    moved(opened + 4);
  }
  const answer = (at, content, mid) => add(at, { type: "gemini", content, thoughts: [], tokens: { input: 10, output: 5, cached: 0, thoughts: 0, tool: 0, total: 15 }, model: "gemini-3-pro" }, mid);
  let asked = null;
  for (const s of steps) {
    if (s.asked) {
      asked = add(s.at, { type: "user", content: [{ text: s.asked }] });
      if (typed) writeFileSync(log, JSON.stringify([...(existsSync(log) ? JSON.parse(readFileSync(log, "utf8")) : []), { sessionId: id, messageId: n, type: "user", message: s.asked, timestamp: iso(s.at) }], null, 2));
    } else if (s.said) answer(s.at, s.said);
    else if (s.edited || s.ran) {
      // Written again, whole, each time the call gets further; then its result.
      const mid = answer(s.at, "I'll do that."), call = s.edited ? { name: "write_file", args: { file_path: s.edited, content: "x" } } : { name: "run_shell_command", args: { command: s.ran } };
      for (const status of ["scheduled", "success"]) add(s.at, { type: "gemini", content: "I'll do that.", thoughts: [], model: "gemini-3-pro", toolCalls: [{ id: `c${mid}`, ...call, status, timestamp: iso(s.at) }] }, mid);
      add(s.at, { type: "user", content: [{ functionResponse: { id: `c${mid}`, name: call.name, response: { output: "ok" } } }] });
    } else if (s.back) write({ $rewindTo: asked });
    else if (s.note) add(s.at, { type: "info", content: s.note });
    else if (s.error) add(s.at, { type: "error", content: s.error });
    else if (typed) {
      // Refused at once, a request is taken out of its history again; the window shows it still.
      if (steps[steps.indexOf(s) - 1]?.asked) write({ $patch: { updates: [], removeIds: [asked] } });
      add(s.at, { type: "error", content: `[API Error: ${s.refused}]\nPlease wait and try again later. To increase your limits, request a quota increase through AI Studio, or switch to another /auth method` });
      add(s.at, { type: "info", content: "This request failed. Press F12 for diagnostics, or run /settings and change \"Error Verbosity\" to full for full details." });
    }
    moved(s.at);
  }
  const last = (steps.at(-1)?.at ?? opened) / 1000;
  utimesSync(file, last, last);
  return file;
}
