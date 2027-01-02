// "Copy a report" for the apps (D-389): the version, the system's version and the last lines of the app's log,
// without names, folders, project names, prompts or keys. The same rules as the Windows app's Report.Clean and
// Messages (windows/app/CliBatonApp.cs, D-347), here so that the Mac app, and later Windows, use one copy.
// It only prints (`cli-baton app-report`); the app puts it on the clipboard, and nothing is sent anywhere.
//
// A line of cli-baton's own (watch or dashboard, as the app logs them) keeps its fixed words, and each gap keeps
// only what can't say who you are or what you work on: a time, a number, an agent's name or words cli-baton itself
// wrote. The list of its messages comes from its source (windows/report-lines.mjs, written by the build). Any
// other line goes through the rules.
import { readFileSync, existsSync } from "node:fs";
import { hostname, homedir, userInfo } from "node:os";
import { basename } from "node:path";

// .NET's \w knows every alphabet, JavaScript's only ASCII: W is .NET's \w, and \w in the rules below means it.
const W = "[\\p{L}\\p{Mn}\\p{Nd}\\p{Pc}]";
const WIN = W.slice(1, -1);
const re = (src, flags = "") => new RegExp(src.replaceAll("\\w", WIN), `gu${flags}`);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

const AGENTS = ["Claude Code", "Gemini CLI", "OpenCode", "Antigravity", "Codex", "Cursor", "Copilot", "Qwen Code", "Pi"];
const SAFE_WORDS = new Set(("am pm a.m. p.m. in at about ago until from to on off and or of tomorrow today yesterday " +
  "ms s sec secs second seconds min mins minute minutes h hr hrs hour hours day days week weeks no yes none one two three").split(" "));

/** cli-baton's own messages from report-lines.txt: { all: [{ words, key, weight, match }], fixed: Set }. */
export function loadMessages(file) {
  const all = [], fixed = new Set();
  if (!file || !existsSync(file)) return { all, fixed };
  for (const l of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (l.startsWith("F\t")) { fixed.add(l.slice(2)); continue; }
    if (!l.startsWith("T\t")) continue;
    const words = l.slice(2).split("\u001f");
    let key = "", weight = 0;
    for (const x of words) { weight += x.length; if (x.length > key.length) key = x; }
    const src = "^" + words.map((w, i) => (i ? "(.*?)" : "") + esc(i === 0 ? w.trimStart() : w)).join("") + "$";
    all.push({ words, key: key.trim(), weight, match: new RegExp(src, "su") });
  }
  return { all, fixed };
}

function safe(gap, fixed) {
  let t = gap.trim();
  if (fixed.has(t)) return true;
  for (const a of AGENTS) t = t.replace(new RegExp(`(?<!${W})${esc(a)}(?!${W})`, "gu"), " ");
  for (const w of t.trim().split(/\s+/)) {
    if (!w) continue;
    if (/^[([]?[\d:.,%+-]*\d[\d:.,%+-]*(ms|s|m|h|d|k|x)?[)\],.;]?$/.test(w)) continue;
    if (SAFE_WORDS.has(w.toLowerCase().replace(/^[(),.;]+|[(),.;]+$/g, ""))) continue;
    return false;
  }
  return true;
}

/** The message with its gaps filled safely, or null when it isn't one of cli-baton's messages. */
export function render(text, messages, depth = 0) {
  if (depth > 3 || !text) return null;
  const lead = text.slice(0, text.length - text.trimStart().length), body = text.slice(lead.length);
  let best = null, got = null;
  for (const m of messages.all) {
    if (best && m.weight <= best.weight) continue;
    if (m.key && !body.includes(m.key)) continue;
    const r = m.match.exec(body);
    if (r) { best = m; got = r; }
  }
  if (!best) return null;
  let out = lead + best.words[0].trimStart();
  for (let i = 1; i < best.words.length; i++) {
    const gap = got[i];
    out += !gap || safe(gap, messages.fixed) ? gap : render(gap, messages, depth + 1) ?? "…";
    out += best.words[i];
  }
  return out;
}

/** Your user name, your home folder's name and the computer's name, and made-up ones for tests: never in a report. */
export function ownNames(env = process.env) {
  const all = [];
  try { all.push(userInfo().username); } catch { /* no user name */ }
  all.push(hostname(), hostname().replace(/\.local$/i, ""), basename(homedir()));
  if (env.CLI_BATON_REPORT_TEST_NAMES) all.push(...env.CLI_BATON_REPORT_TEST_NAMES.split("|"));
  return [...new Set(all.map((n) => String(n ?? "").trim()).filter((n) => n.length >= 3))];
}

const ownFile = (name) => { const n = name.toLowerCase(); return n.startsWith("cli-baton") || ["node.exe", "node.js", "app.log", "msedgewebview2.exe"].includes(n); };

/** A line that isn't one of cli-baton's messages: what could say who you are or what you work on, taken out. */
export function rules(line, names = []) {
  let s = line;
  s = s.replace(/https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?[^\s"'<>]*/giu, "[the local page]");
  s = s.replace(/https?:\/\/([^/\s"'<>:]+)[^\s"'<>]*/giu, (_, h) => `[an address at ${h.toLowerCase()}]`);
  s = s.replace(re("[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+"), "[an email]");
  s = s.replace(re("\u201c[^\u201d]*\u201d|\"[^\"]*\"|(?<=^|[\\s(:=\\[])'[^'\\r\\n]{1,300}'(?=$|[\\s),.;:\\]])"), "[quoted words]");
  // Folders: a drive, a share, your home (~), and a Mac's and Linux's own top folders (a Mac's /Users and /Volumes too).
  s = s.replace(re("(?<![\\w])[a-z]:[\\\\/][^\"'<>|\\r\\n]*|\\\\\\\\[^\\s\\\\]+\\\\[^\"'<>|\\r\\n]*|~[\\\\/][^\"'<>|\\r\\n]*|(?<![\\w.])/(users|home|tmp|var|mnt|private|opt|root|srv|volumes)/[^\"'<>|\\r\\n]*", "i"), "[a folder]");
  s = s.replace(/token=[^\s&"']+/giu, "token=[hidden]");
  s = s.replace(re("(?<![\\w])bearer\\s+\\S+", "i"), "Bearer [hidden]");
  s = s.replace(re("(?<![\\w])(sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abpr]|glpat|AKIA)[-_]?[A-Za-z0-9_-]{8,}", "i"), "[a key]");
  s = s.replace(/[A-Za-z0-9+/_=-]{24,}/gu, "[a long code]");
  // Between backticks: a file, a branch, a command with them in it. Only cli-baton's own commands stay.
  s = s.replace(/`([^`\r\n]*)`/gu, (m, inner) => (/^cli-baton( [a-z-]+)*( --?[a-z-]+)*$/.test(inner) ? m : "[words between backticks]"));
  // Files: a relative path, a name with a file ending, a dotfile.
  s = s.replace(re("(?<![\\w.\\[\\]/\\\\-])[\\w@.+-]*[A-Za-z_][\\w@.+-]*(?:[\\\\/][\\w@.+-]+)+[\\\\/]?"), "[a file]");
  s = s.replace(re("(?<!\\[an address at )(?<![\\w.\\[/\\\\-])[\\w@+-][\\w@.+-]*\\.[A-Za-z][A-Za-z0-9]{0,7}(?![\\w(])"), (m) => (ownFile(m) ? m : "[a file]"));
  s = s.replace(re("(?<![\\w.\\]])\\.[A-Za-z_][\\w.-]*"), "[a file]");
  for (const n of names) s = s.replace(new RegExp(`(?<!${W})${esc(n)}(?!${W})`, "giu"), "[a name]");
  return s;
}

/** One log line, cleaned. */
export function clean(line, messages, names) {
  const own = /^(\S+ (?:watch|dashboard)[:!] )(\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp]\.?[Mm]\.?)?\s+)?(.*)$/su.exec(line ?? "");
  if (own) {
    const known = render(own[3], messages);
    if (known != null) return own[1] + (own[2] ?? "") + known;
  }
  return rules(line ?? "", names);
}

/** The report: the lines the app gives (its version, the system's), then the last 40 lines of its log, cleaned. */
export function appReport({ head = [], log = null, lines = null, env = process.env, max = 40 } = {}) {
  const messages = loadMessages(lines), names = ownNames(env);
  let text = [];
  try { if (log && existsSync(log)) text = readFileSync(log, "utf8").split(/\r\n|\r|\n/); } catch { text = []; }
  if (text.length && text[text.length - 1] === "") text.pop();
  return [...head, "The last lines of its log (names, folders, quoted words and keys taken out):", ...text.slice(-max).map((l) => clean(l, messages, names))].join("\n") + "\n";
}
