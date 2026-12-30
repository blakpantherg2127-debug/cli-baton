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
const BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/, END = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
/** The line numbers (from 1) of one side of a file that are inside a private key; "?" when the file couldn't be read whole. */
async function keyLines(repo, rev) {
  const r = await gitOut(repo, ["show", "--no-textconv", rev], 2 * 1024 * 1024);
  if (r.cut) return "?";
  if (r.code !== 0) return null;
  const out = new Set(), lines = r.out.split("\n");
  for (let i = 0, open = false; i < lines.length; i++) {
    if (!open && BEGIN.test(lines[i])) open = true;
    if (open) out.add(i + 1);
    if (open && END.test(lines[i])) open = false;
  }
  return out;
}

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
  // A private key is hidden as a whole: which lines of each side are inside one, from the whole file, since the
  // changes can start in the middle of a key, where no line shows what it is part of.
  const base = (await gitOut(repo, ["merge-base", into, branch], 4096)).out.trim();
  const [oldKey, newKey] = await Promise.all([status === "added" ? null : keyLines(repo, `${base}:${file}`), status === "removed" ? null : keyLines(repo, `${branch}:${file}`)]);
  // Too big to read whole: a line that looks like a key's body is hidden.
  const inKey = (t, at, text) => { const k = t === "-" ? oldKey : newKey; return k === "?" ? BEGIN.test(text) || END.test(text) || /^[A-Za-z0-9+/=]{40,}$/.test(text) : Boolean(k?.has(at)); };
  const hunks = []; let shown = 0, hidden = 0, cur = null, full = !r.cut, oldAt = 0, newAt = 0;
  for (const raw of r.out.slice(head.length).split("\n")) {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (at) { cur = { old: Number(at[1]), new: Number(at[2]), lines: [] }; oldAt = cur.old; newAt = cur.new; hunks.push(cur); continue; }
    if (!cur || !raw || raw.startsWith("\\")) continue;
    const t = raw[0];
    if (t !== "+" && t !== "-" && t !== " ") continue;
    if (shown >= maxLines) { full = false; break; }
    let text = raw.slice(1).replace(/\r$/, "");
    const clean = inKey(t, t === "-" ? oldAt : newAt, text) ? "<a private key, hidden>" : redact(text);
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
