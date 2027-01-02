// Pi's session files, laid out as version 1.11.0 writes them, for tests.
import { appendFileSync, existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const iso = (at) => new Date(at).toISOString();
let n = 0;
const leaf = new Map(); // a file → its last record, which the next one names as its parent

/**
 * Begins a session of `<home>/.pi/agent/sessions`, or adds to it, and returns its file. `steps`, in order: { at, asked },
 * { at, said }, { at, edited: file } and { at, refused: "the company's words", again } (`again`: Pi takes the failed
 * answer out and tries once more). `opened`: when Pi was started, `wait` ms before the first request by default, which a
 * program sends at once.
 */
export function piSession(home, { id, cwd, model = "google/gemini-3.5-flash", wait = 20000, name = null, steps = [], opened = (steps[0]?.at ?? Date.now()) - wait }) {
  const dir = join(home, ".pi", "agent", "sessions", `--${String(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`), file = join(dir, `${iso(opened).replace(/[:.]/g, "-")}_${id}.jsonl`);
  const [provider, modelId] = [model.split("/")[0], model.split("/").slice(1).join("/")];
  const add = (at, r) => { const e = `e${String(++n).padStart(7, "0")}`; appendFileSync(file, JSON.stringify({ type: "message", id: e, parentId: leaf.get(file) ?? null, timestamp: iso(at), ...r }) + "\n"); leaf.set(file, e); return e; };
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ type: "session", version: 3, id, timestamp: iso(opened), cwd: String(cwd) }) + "\n");
    add(opened + 58, { type: "model_change", provider, modelId });
    if (name) add(opened + 60, { type: "session_info", name });
    add(steps[0]?.at ?? opened, { message: { role: "system", content: "You are an expert coding assistant.", sections: [], toolsAdded: [] } });
  }
  const answer = (at, content, stopReason, more = {}) => add(at, { message: { role: "assistant", content, api: "openai-completions", provider, model: modelId, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason, timestamp: at, ...more } });
  for (const s of steps) {
    if (s.asked) add(s.at, { message: { role: "user", content: [{ type: "text", text: s.asked }], timestamp: s.at } });
    else if (s.said) answer(s.at, [{ type: "text", text: s.said }], "stop");
    else if (s.edited) { answer(s.at, [{ type: "toolCall", id: "c1", name: "write", arguments: { path: s.edited, content: "x" } }], "toolUse"); add(s.at, { message: { role: "toolResult", toolCallId: "c1", toolName: "write", content: [{ type: "text", text: "ok" }], isError: false, timestamp: s.at } }); }
    else { const failed = answer(s.at, [], "error", { errorMessage: s.refused }); if (s.again) add(s.at + 4, { type: "context_edit", targetId: failed, replacement: null }); }
  }
  const last = (steps.at(-1)?.at ?? opened) / 1000;
  utimesSync(file, last, last);
  return file;
}
