// What finished work changed in one file (D-363), for Review: the added and removed lines, read only when the file is
// opened. Text only, from the project: the page sets it as text. Bounded, so a large, binary or generated file, or
// hundreds of files, stay quick, with a line saying what is left out. Secrets are hidden as everywhere else.
import { spawn } from "node:child_process";

const GENERATED = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|go\.sum|composer\.lock|Gemfile\.lock|packages\.lock\.json)$|\.min\.(?:js|css)$|\.map$|(?:^|\/)(?:dist|build|out|vendor|node_modules|__snapshots__|\.next|coverage)\//i;

/** Runs git and keeps at most `max` bytes of what it prints: { code, out, cut }. */
function gitOut(cwd, args, max) {
  return new Promise((ok) => {
    const p = spawn("git", ["-c", "core.quotepath=false", ...args], { cwd, windowsHide: true, env: { ...process.env, GIT_LITERAL_PATHSPECS: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" } });
    const parts = []; let size = 0, cut = false;
    p.stdout.on("data", (b) => { if (cut) return; if (size + b.length > max) { parts.push(b.subarray(0, max - size)); size = max; cut = true; p.kill(); } else { parts.push(b); size += b.length; } });
    p.stderr.resume();
    const timer = setTimeout(() => { cut = true; p.kill(); }, 20000);
    p.on("error", () => { clearTimeout(timer); ok({ code: null, out: "", cut }); });
    p.on("close", (code) => { clearTimeout(timer); ok({ code: cut ? 0 : code, out: Buffer.concat(parts).toString("utf8"), cut }); });
  });
}

/**
 * One file's changes between `into` and `branch`: { ok: true, file, status: "added"|"removed"|"changed", kind:
 * "text"|"binary"|"generated", hunks: [{ old, new, lines: [{ t: "+"|"-"|" ", text }] }], shown, left, hidden } or
 * { ok: false, why }. `left` counts the lines not shown; `hidden` the lines a secret was hidden in.
 */
export async function fileDiff({ repo, into, branch, file, redact = (s) => s, maxLines = 1200, maxBytes = 400 * 1024, maxLine = 600 }) {
  if (typeof file !== "string" || !file || file.length > 1000 || /[\0\r\n]/.test(file)) return { ok: false, why: "That isn't a file name." };
  const names = await gitOut(repo, ["diff", "--name-only", "-z", "--no-renames", `${into}...${branch}`, "--", "."], 8 * 1024 * 1024);
  if (names.code !== 0) return { ok: false, why: "Git couldn't compare the work with its branch here." };
  if (!names.out.split("\0").includes(file)) return { ok: false, why: "This work didn't change that file." };
  const stat = await gitOut(repo, ["diff", "--numstat", "--no-renames", `${into}...${branch}`, "--", file], 64 * 1024);
  const [a, d] = stat.out.split("\t");
  const total = a === "-" ? null : (Number(a) || 0) + (Number(d) || 0);
  if (GENERATED.test(file)) return { ok: true, file, status: "changed", kind: "generated", hunks: [], shown: 0, left: total ?? 0, hidden: 0 };
  const r = await gitOut(repo, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "-U3", `${into}...${branch}`, "--", file], maxBytes);
  if (r.code !== 0) return { ok: false, why: "Git couldn't show this file's changes." };
  const head = r.out.slice(0, r.out.indexOf("\n@@") + 1 || r.out.length);
  const status = /^new file mode/m.test(head) ? "added" : /^deleted file mode/m.test(head) ? "removed" : "changed";
  if (/^Binary files .* differ$/m.test(head) || total == null) return { ok: true, file, status, kind: "binary", hunks: [], shown: 0, left: 0, hidden: 0 };
  const hunks = []; let shown = 0, hidden = 0, cur = null, full = !r.cut, oldAt = 0, newAt = 0;
  for (const raw of r.out.slice(head.length).split("\n")) {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (at) { cur = { old: Number(at[1]), new: Number(at[2]), lines: [] }; oldAt = cur.old; newAt = cur.new; hunks.push(cur); continue; }
    if (!cur || !raw || raw.startsWith("\\")) continue;
    const t = raw[0];
    if (t !== "+" && t !== "-" && t !== " ") continue;
    if (shown >= maxLines) { full = false; break; }
    let text = raw.slice(1).replace(/\r$/, "");
    const clean = redact(text);
    if (clean !== text) { hidden++; text = clean; }
    if (text.length > maxLine) text = `${text.slice(0, maxLine)} …`;
    cur.lines.push({ t, text, at: t === "-" ? oldAt : newAt });
    if (t !== "+") oldAt++;
    if (t !== "-") newAt++;
    shown++;
  }
  const changedShown = hunks.reduce((n, h) => n + h.lines.filter((l) => l.t !== " ").length, 0);
  return { ok: true, file, status, kind: "text", hunks: hunks.filter((h) => h.lines.length), shown, left: full ? 0 : Math.max(0, (total ?? 0) - changedShown), hidden };
}
