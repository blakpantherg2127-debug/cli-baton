// Files whose line endings the work converts wholesale (LF to CRLF or back), as an editor or a
// tool on Windows does. Every line of the file shows as changed, so review can't see the real
// change, and a shell script with CRLF endings no longer runs. The tests pass either way. The
// relay sends the work back to restore the file's endings and keep its change (D-107).

import { runProcess } from "./process.js";

async function git(cwd, args, signal) {
  const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 30000, signal }).catch(() => null);
  return r?.code === 0 ? String(r.stdout) : null;
}

/** The share of a text's lines that end in CRLF, or null for a short or binary text. */
export function crlfShare(text) {
  if (text.includes("\0")) return null;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length < 5) return null;
  return lines.filter((l) => l.endsWith("\r")).length / lines.length;
}

/** "lf→crlf", "crlf→lf" or null, for a file's text before and after. */
export function endingFlip(before, after) {
  const a = crlfShare(before), b = crlfShare(after);
  if (a === null || b === null) return null;
  if (a <= 0.1 && b >= 0.9) return "lf→crlf";
  if (a >= 0.9 && b <= 0.1) return "crlf→lf";
  return null;
}

/** The files changed between two revisions whose line endings were converted: [{ path, flip }]. */
export async function convertedLineEndings(cwd, from, to = "HEAD", { signal } = {}) {
  const names = await git(cwd, ["diff", "--name-only", "--diff-filter=M", "-z", from, to], signal);
  const out = [];
  for (const path of (names ?? "").split("\0").filter(Boolean).slice(0, 200)) {
    if (/(^|\/)(node_modules|vendor)\/|\.(bat|cmd|ps1|sln|vcxproj)$/i.test(path)) continue;
    const [before, after] = await Promise.all([git(cwd, ["show", `${from}:${path}`], signal), git(cwd, ["show", `${to}:${path}`], signal)]);
    if (before === null || after === null) continue;
    const flip = endingFlip(before, after);
    if (flip) out.push({ path, flip });
  }
  return out;
}

/** "lib.js (LF to CRLF)", for the problem sent to the next agent. */
export function describeLineEndings(list, max = 5) {
  const shown = list.slice(0, max).map((f) => `${f.path} (${f.flip === "lf→crlf" ? "LF to CRLF" : "CRLF to LF"})`);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}
