// Whether a Claude Code session that stopped at a usage limit is working on its task again (D-257).
//
// At the reset Claude Code wakes the session's helper agents by itself. No prompt is sent, so the hook
// that answers its restart (restart-check.js) never sees it: on 2026-12-25 eleven helpers went back to
// work within three seconds, in the folder where a relay was finishing the same task. A helper's own log
// shows it, with no clock needed: the last thing it answered was the limit, and now it answers again.
// Read only.
import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

const TAIL = 4 * 1024 * 1024;       // a log also holds whole requests, so its last answer can be far from its end
const EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

function read(file, from, max) {
  let fd;
  try { fd = openSync(file, "r"); } catch { return null; }
  try {
    const size = fstatSync(fd).size, start = Math.max(from, size - max, 0), buf = Buffer.alloc(Math.max(0, size - start));
    const n = readSync(fd, buf, 0, buf.length, start);
    // Up to the last whole line: the next one may still be being written.
    const end = buf.subarray(0, n).lastIndexOf(10) + 1;
    return { text: buf.subarray(0, end).toString("utf8"), next: end ? start + end : from };
  } catch { return null; } finally { closeSync(fd); }
}

/** What each answer in this part of a log is: "wall", "edit" or "answer", in order. */
function answers(text) {
  const out = [];
  for (const l of text.split("\n")) {
    if (!l.includes('"assistant"')) continue;
    let r; try { r = JSON.parse(l); } catch { continue; } // the cut first line of a tail
    if (r.type !== "assistant") continue;
    if (r.error === "rate_limit") out.push("wall");
    else if (r.error || r.message?.model === "<synthetic>") continue; // Claude Code's own words, not the model's
    else out.push(Array.isArray(r.message?.content) && r.message.content.some((c) => c?.type === "tool_use" && EDITS.has(c.name)) ? "edit" : "answer");
  }
  return out;
}

function helperLogs(dir) {
  const out = [];
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.isDirectory()) out.push(...helperLogs(join(dir, e.name)));
    else if (/^agent-.*\.jsonl$/.test(e.name)) out.push(join(dir, e.name));
  }
  return out;
}

/**
 * Watches the session whose log is `main`, from now on. The returned function says whether the session
 * went on with its work since: a helper that had stopped at the limit answers again, or the session or a
 * new helper edits a file. A question you ask in the stopped chat isn't that, nor is a helper that was
 * still finishing up when the watching began.
 */
export function sessionBack(main) {
  const logs = new Map(), helpers = main.replace(/\.jsonl$/, "");
  const add = (file, known) => {
    const r = known ? read(file, 0, TAIL) : null;
    logs.set(file, { next: r?.next ?? 0, stopped: r ? answers(r.text).at(-1) === "wall" : false, fresh: !known });
  };
  add(main, true);
  for (const f of helperLogs(join(helpers, "subagents"))) add(f, true);
  let back = false;
  return () => {
    if (back) return true;
    for (const f of helperLogs(join(helpers, "subagents"))) if (!logs.has(f)) add(f, false);
    for (const [file, st] of logs) {
      let size; try { size = statSync(file).size; } catch { continue; }
      if (size <= st.next) continue;
      const r = read(file, st.next, TAIL);
      if (!r) continue;
      st.next = r.next;
      for (const a of answers(r.text)) {
        if (a === "wall") { st.stopped = true; continue; }
        if (file === main ? a === "edit" : st.stopped || (st.fresh && a === "edit")) return (back = true);
      }
    }
    return false;
  };
}
