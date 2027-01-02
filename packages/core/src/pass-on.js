// What a session leaves next to its words (D-304, D-305), passed on to the agent that takes over: the
// pictures the user sent, the files the agent kept in a temp folder, and the notes it keeps about the project.
//
// The words alone aren't enough: "make it look like this picture" reached the next agent without the
// picture (found on a made-up session, then counted: 22 of 150 real ones had pictures, 34 temp files, of
// which 9 in 10 were gone later). So a pickup copies them, while they are there, into
// <state folder>/passed-on/<session>/<log>/, inside the project (git ignores it), where every agent may read.
//
// Read only for the session's own files. Text goes through the redactor; files named like a store of keys,
// and notes about the user as a person, aren't taken. The setting `pass-on` (all, files, off) limits it.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isAsk } from "./handoff.js";
import { claudeSlug, realPath } from "./locate.js";
import { insideNeverTouch, neverTouch, readProjectSettings, settingValue } from "./settings.js";
import { claudeQueuedLine, claudeQueuedMessage, claudeTurnLine, claudeUserTurn, codexUserText, fromCodexRollout, jsonLines, textOfBlocks } from "./spec.js";
import { many } from "./words.js";

const MAX = { pictures: 8, pictureBytes: 15e6, checkBytes: 3.5e6, checkChars: 8000, files: 10, fileBytes: 256 * 1024, notes: 60, noteBytes: 64 * 1024, indexChars: 2500 };
const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf" };
const PICTURE_FILE = /\.(?:png|jpe?g|gif|webp|pdf)$/i;
// Names that hold keys or sign-ins. What is inside any other text file still goes through the redactor.
const SECRET_FILE = /^\.env|\.(?:pem|key|p12|pfx|jks|kdbx|sqlite3?|db)$|^id_(?:rsa|dsa|ecdsa|ed25519)|^\.?(?:credentials?|cookies?|auth|secrets?|netrc|npmrc|pgpass)(?:\.|$)/i;

// What a command left in the scratch folder only to be read once: not worth a line, unless the agent wrote it itself.
const OUTPUT_FILE = /\.(?:log|out|err|sha|code|pid|lock|tmp|bak)$/i;

// What a checker is shown of the agent's own files: what it wrote down, not its scripts.
const DOCUMENT = /\.(?:md|txt|json|csv|ya?ml)$/i;

const fwd = (p) => String(p).replace(/\\/g, "/");
/** Git Bash's /c/Users/… is C:\Users\… to everything else on Windows. */
const native = (p) => (process.platform === "win32" ? String(p).replace(/^\/([a-z])\//i, (_, d) => `${d.toUpperCase()}:/`) : String(p));
const inside = (p, dir) => { const r = relative(realPath(dir), realPath(p)); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };

/** Whether a path is the agent's own scratch space: a temp folder, or where Claude Code keeps a plan. */
export function isTempPath(p) {
  const n = fwd(p);
  return /\/(?:te?mp|scratchpad)\//i.test(n) || /\/\.claude\/plans\/[^/]+\.md$/i.test(n) || inside(p, tmpdir());
}

/** The user's messages in order, those with no answer in between taken as one: [{ words, pictures: [{ n, data, ext }] }]. */
function asks(messages) {
  const out = [];
  let open = false, n = 0;
  for (const m of messages) {
    if (m.agent) { open = false; continue; }
    if (!m.words && !m.pictures.length) continue;
    if (!open) out.push({ words: "", pictures: [] });
    open = true;
    const a = out.at(-1);
    a.words = [a.words, m.words].filter(Boolean).join(" ");
    for (const p of m.pictures) a.pictures.push({ ...p, n: ++n });
  }
  return out;
}

const dataUrl = (u) => { const m = /^data:([\w/+.-]+);base64,(.+)$/s.exec(String(u ?? "")); return m ? { data: m[2], ext: EXT[m[1]] } : null; };
const blocksOf = (content) => (Array.isArray(content) ? content : []);

// The scratch folder as a command names it: in quotes when its path has a space (C:\Users\Ann Lee\…), else maybe without.
const SCRATCH = /(["'])((?:[A-Za-z]:[\\/]|\/)(?:(?!\1)[^\n`<>|;*?$])*?[\\/]scratchpad)(?=[\\/]|\1)|((?:[A-Za-z]:[\\/]|\/)[^\s"'`<>|;*?$]*?[\\/]scratchpad)(?=[\\/"'\s]|$)/g;

/** What a Claude Code log holds of all this: { messages, files: Map(path → content or null), scratch: Map(folder → mentions), since }. */
function readClaude(text) {
  const messages = [], files = new Map(), scratch = new Map();
  let since = null;
  for (const rec of jsonLines(text, (l) => claudeTurnLine(l) || claudeQueuedLine(l), { damaged: { lines: [] } })) {
    const m = claudeQueuedMessage(rec) ?? rec;
    since ??= Date.parse(m.timestamp) || null;
    if (m.isSidechain) continue;
    if (m.type === "user" && !m.isMeta && !m.isCompactSummary) {
      const blocks = blocksOf(m.message?.content);
      if (blocks.some((b) => b?.type === "tool_result")) continue;
      const pictures = blocks.filter((b) => (b?.type === "image" || b?.type === "document") && b.source?.type === "base64").map((b) => ({ data: b.source.data, ext: EXT[b.source.media_type] })).filter((p) => p.data && p.ext);
      messages.push({ words: claudeUserTurn(m, textOfBlocks(m.message?.content))?.text ?? "", pictures });
    } else if (m.type === "assistant") {
      messages.push({ agent: true });
      for (const c of blocksOf(m.message?.content)) {
        if (c?.type !== "tool_use") continue;
        const path = c.input?.file_path, said = `"${path ?? ""}"\n${c.input?.command ?? ""}`;
        for (const [, , quoted, plain] of said.matchAll(SCRATCH)) { const d = native(quoted ?? plain); scratch.set(d, (scratch.get(d) ?? 0) + 1); }
        if (!path || !isTempPath(path)) continue;
        // Its text as the log has it, for when the file itself is gone by now.
        if (c.name === "Write") files.set(path, String(c.input.content ?? ""));
        else if (c.name === "Edit" || c.name === "MultiEdit") {
          let now = files.get(path) ?? null;
          for (const e of c.input.edits ?? [c.input]) {
            const from = String(e.old_string ?? "");
            now = now != null && from && now.includes(from) ? (e.replace_all ? now.split(from).join(String(e.new_string ?? "")) : now.replace(from, () => String(e.new_string ?? ""))) : null;
          }
          files.set(path, now);
        }
      }
    }
  }
  return { messages, files, attached: [], scratch, since };
}

/** The same of a Codex rollout. Files the user attached in the Codex app are named above the request, by path. */
function readCodex(text) {
  const messages = [], files = new Map(), attached = [];
  let since = null;
  for (const m of jsonLines(text, (l) => l.includes('"message"') && l.includes('"response_item"'), { damaged: { lines: [] } })) {
    const p = m.payload ?? {};
    if (m.type !== "response_item" || p.type !== "message") continue;
    since ??= Date.parse(m.timestamp) || null;
    if (p.role === "assistant") { messages.push({ agent: true }); continue; }
    if (p.role !== "user") continue;
    const raw = textOfBlocks(p.content);
    const at = raw.search(/^## My request(?: for Codex)?:\s*$/m);
    const listed = at < 0 ? null : /^# Files mentioned by the user:\s*$([\s\S]*)/m.exec(raw.slice(0, at))?.[1];
    for (const [, f] of (listed ?? "").matchAll(/^## [^\n]*?: ((?:[A-Za-z]:[\\/]|\/)[^\n]+?)\s*$/gm)) attached.push(f);
    messages.push({ words: codexUserText(raw) ?? "", pictures: blocksOf(p.content).filter((b) => b?.type === "input_image").map((b) => dataUrl(b.image_url)).filter((x) => x?.data && x.ext) });
  }
  for (const r of fromCodexRollout(text)) if (r.type === "file" && isTempPath(r.path)) files.set(r.path, null);
  return { messages, files, attached, scratch: new Map(), since };
}

/** Text files directly in the agent's scratch folder, from this session. */
function scratchFiles({ scratch, since }, sessionId) {
  const dirs = [...scratch.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
  // Claude Code names the folder by the session, so it is known even when the log never says it.
  const root = join(tmpdir(), "claude");
  if (sessionId) try { for (const d of readdirSync(root)) dirs.push(join(root, d, String(sessionId), "scratchpad")); } catch { /* none */ }
  const dir = dirs.find((d) => existsSync(d));
  if (!dir) return { dir: null, files: [] };
  const files = [];
  try { for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isFile() && !e.name.startsWith(".") && !OUTPUT_FILE.test(e.name)) { const f = join(dir, e.name); if (!since || statSync(f).mtimeMs >= since) files.push(f); } } catch { /* unreadable */ }
  return { dir, files };
}

/** A small text file's content, or null: not a file (a link isn't followed), too big, or not text. */
function smallText(f, max) {
  try {
    const st = lstatSync(f);
    if (!st.isFile() || !st.size || st.size > max) return null;
    const b = readFileSync(f);
    return b.includes(0) ? null : { text: b.toString("utf8"), at: st.mtimeMs };
  } catch { return null; }
}

const NOTE_LINK = /\]\(([^)\s]+\.md)\)/;
/** Claude Code's notes for the project of this log: { files: [{ name, text }], index: [line] }. Notes about the user as a person stay out. */
export function claudeNotes(log, { cwd = null, off = [] } = {}) {
  const own = notesIn(join(dirname(log), "memory"));
  if (own.index.length || !cwd) return own;
  // In a worktree or a subfolder, Claude Code keeps them under the main checkout (found in real sessions).
  const main = mainCheckout(cwd);
  return main && !insideNeverTouch(main, off) ? notesIn(join(dirname(dirname(log)), claudeSlug(main), "memory")) : own;
}

/** The main checkout of the repository `cwd` is in, from its .git, or null. */
function mainCheckout(cwd) {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const g = join(d, ".git");
    try {
      if (statSync(g).isDirectory()) return d;
      const dir = resolve(d, /^gitdir:\s*(.+)$/m.exec(readFileSync(g, "utf8"))[1].trim());
      const common = resolve(dir, readFileSync(join(dir, "commondir"), "utf8").trim());
      return basename(common) === ".git" ? dirname(common) : null;
    } catch { if (existsSync(g) || dirname(d) === d) return null; }
  }
}

function notesIn(dir) {
  let names; try { names = readdirSync(dir).filter((f) => /\.md$/i.test(f)).sort(); } catch { return { files: [], index: [] }; }
  const files = [];
  for (const name of names.filter((n) => n !== "MEMORY.md").slice(0, MAX.notes)) {
    const t = smallText(join(dir, name), MAX.noteBytes);
    const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(t?.text ?? "")?.[1] ?? "";
    if (t && !SECRET_FILE.test(name) && !/^\s*type:\s*["']?user\b/m.test(head)) files.push({ name, text: t.text, about: /^description:\s*(.+)$/m.exec(head)?.[1]?.trim() ?? null });
  }
  const kept = new Set(files.map((f) => f.name));
  const own = smallText(join(dir, "MEMORY.md"), MAX.noteBytes)?.text;
  const index = own != null
    ? own.split(/\r?\n/).filter((l) => l.trim() && !/^#/.test(l) && (!NOTE_LINK.test(l) || kept.has(basename(NOTE_LINK.exec(l)[1]))))
    : files.map((f) => `- [${f.name}](${f.name})${f.about ? `: ${f.about}` : ""}`);
  return { files, index };
}

const partName = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "log";
const rootOf = (gw, id) => join(gw.stateDir, "passed-on", id);
const readIndex = (dir) => { try { const j = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")); return j && typeof j === "object" ? j : null; } catch { return null; } };
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** What may be passed on: "all", "files" (pictures and files, no notes) or "off". */
export async function passOnMode({ cwd, env = process.env } = {}) {
  try { return settingValue("pass-on", { env, ...(cwd ? await readProjectSettings(cwd) : {}) }).value; } catch { return "off"; }
}

/**
 * Copies what came with a session (its log: { tool, file, id }) into the state folder, under the cli-baton
 * session `id`. A copy made earlier of a file that is gone by now is kept. Returns { pictures, files, notes }.
 */
export async function passOn(gw, id, source, { cwd = null, env = process.env } = {}) {
  const none = { pictures: 0, files: 0, notes: 0 };
  if (!gw.stateDir || !source?.file || !["claude", "codex"].includes(source.tool)) return none;
  const mode = await passOnMode({ cwd, env });
  if (mode === "off") return none;
  const redact = gw.redact ?? ((s) => s);
  const off = neverTouch(settingValue("never-touch", { env }).value).folders;
  const got = source.tool === "claude" ? readClaude(readFileSync(source.file, "utf8")) : readCodex(readFileSync(source.file, "utf8"));
  prune(gw.stateDir, id);
  const dir = join(rootOf(gw, id), `${source.tool}-${partName(source.id)}`), before = readIndex(dir);
  const write = (name, body) => { const f = join(dir, name); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); return name; };

  // Pictures: those of the first and the latest request, then the most recent ones.
  const groups = asks(got.messages);
  const now = groups.findLast((g) => g.pictures.length || isAsk(g.words));
  const pics = groups.flatMap((g) => g.pictures.map((p) => ({ ...p, words: g.words, latest: g === now, first: g === groups[0] })));
  for (const f of got.attached.filter((x) => PICTURE_FILE.test(x))) try { if (lstatSync(f).size <= MAX.pictureBytes) pics.push({ n: `a${pics.length + 1}`, bytes: readFileSync(f), ext: f.split(".").at(-1).toLowerCase(), words: now?.words ?? "", latest: false }); } catch { /* gone */ }
  const seen = new Map(), pictures = [];
  for (const p of pics.toSorted((a, b) => (b.latest - a.latest) || (Boolean(b.first) - Boolean(a.first)) || pics.indexOf(b) - pics.indexOf(a))) {
    if (pictures.length >= MAX.pictures) break;
    const bytes = p.bytes ?? Buffer.from(p.data, "base64");
    if (!bytes.length || bytes.length > MAX.pictureBytes) continue;
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (seen.has(hash)) continue;
    seen.set(hash, true);
    pictures.push({ file: write(`picture-${p.n}.${p.ext}`, bytes), words: redact(clip(p.words, 160)), latest: p.latest });
  }

  // Files: what the agent wrote outside the project, what is in its scratch folder, what the user attached.
  const scratch = scratchFiles(got, source.tool === "claude" ? source.id : null);
  const found = [];
  const project = [cwd].filter(Boolean);
  const add = (path, { logged = null, attached = false } = {}) => {
    const p = native(path), key = fwd(realPath(p)).toLowerCase();
    if (found.some((x) => x.key === key) || SECRET_FILE.test(basename(p)) || (!attached && project.some((d) => inside(p, d))) || insideNeverTouch(dirname(p), off)) return;
    const disk = smallText(p, MAX.fileBytes);
    const text = disk?.text ?? (existsSync(p) || logged == null || logged.length > MAX.fileBytes ? null : logged);
    if (text?.trim()) found.push({ key, was: resolve(p), text, at: disk?.at ?? 0, attached });
  };
  for (const f of got.attached.filter((x) => !PICTURE_FILE.test(x))) add(f, { attached: true });
  for (const [p, logged] of [...got.files].reverse()) add(p, { logged });
  for (const f of scratch.files) add(f);
  const list = found.toSorted((a, b) => (b.attached - a.attached) || b.at - a.at).slice(0, MAX.files);
  const names = new Map((before?.files ?? []).map((f) => [f.was, f.file]));
  const taken = new Set(names.values());
  const files = list.map((f) => {
    const base = basename(f.was).replace(/[^\w.() -]/g, "_").slice(-80);
    let name = names.get(f.was) ?? `files/${base}`;
    for (let n = 2; !names.has(f.was) && taken.has(name); n++) name = `files/${n}-${base}`;
    taken.add(name);
    return { file: write(name, redact(f.text)), was: f.was, ...(f.attached ? { attached: true } : {}) };
  });
  // Gone since the last pickup: the copy made then is all there is.
  for (const f of before?.files ?? []) if (files.length < MAX.files && !files.some((x) => x.was === f.was) && !existsSync(f.was) && existsSync(join(dir, f.file))) files.push(f);

  const notes = mode === "all" && source.tool === "claude" ? claudeNotes(source.file, { cwd, off }) : { files: [], index: [] };
  rmSync(join(dir, "notes"), { recursive: true, force: true }); // copies made here: a note removed since goes too
  for (const n of notes.files) write(`notes/${n.name}`, redact(n.text));
  const index = notes.index.map((l) => redact(l));
  if (index.length) write("notes/MEMORY.md", `${index.join("\n")}\n`);

  if (!pictures.length && !files.length && !index.length) return none;
  write("index.json", `${JSON.stringify({ version: 1, tool: source.tool, at: new Date().toISOString(), pictures, files, scratch: files.length ? scratch.dir : null, notes: index }, null, 1)}\n`);
  return { pictures: pictures.length, files: files.length, notes: notes.files.length || index.length };
}

/** Copies of sessions picked up more than 30 days ago go: they hold what the user showed an agent. */
function prune(stateDir, keep, days = 30) {
  const root = join(stateDir, "passed-on");
  let ids; try { ids = readdirSync(root); } catch { return; }
  for (const id of ids) {
    if (id === keep) continue;
    try { if (statSync(join(root, id)).mtimeMs < Date.now() - days * 86400000 && readdirSync(join(root, id)).every((x) => (Date.parse(readIndex(join(root, id, x))?.at) || 0) < Date.now() - days * 86400000)) forgetPassedOn(stateDir, id); } catch { /* raced */ }
  }
}

const NAMES = { claude: "Claude Code", codex: "Codex" };

/** What was passed on, for the user, or "". */
export function passedOnLine(r) {
  const parts = [r.pictures && many(r.pictures, "picture"), r.files && many(r.files, "temp file"), r.notes && many(r.notes, "project note")].filter(Boolean);
  if (!parts.length) return "";
  return ` Passing on ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]} with it (copies in .clibaton/passed-on; the setting pass-on limits this).`;
}

/** One line per folder they came from, so a long path is said once. */
function byFolder(files) {
  const by = new Map();
  for (const f of files) { const d = dirname(f.was); by.set(d, [...(by.get(d) ?? []), f.file]); }
  return [...by].map(([d, list]) => `- ${list.join(", ")} (from ${d})`);
}

/**
 * The handoff's part about them for the agent `tool`, or "": where the copies are and what each is. An agent
 * isn't given its own notes: it reads those itself. `brief` leaves the notes' lines out, for a tight budget.
 */
export function passedOnText(gw, id, { cwd = null, tool = null, mode = "all", brief = false } = {}) {
  if (!gw.stateDir || mode === "off" || !existsSync(rootOf(gw, id))) return "";
  const out = [];
  for (const name of readdirSync(rootOf(gw, id)).sort()) {
    const dir = join(rootOf(gw, id), name), x = readIndex(dir);
    if (!x) continue;
    const here = fwd(cwd && inside(dir, cwd) ? relative(realPath(cwd), realPath(dir)) : dir), lines = [];
    const pic = (p) => `- ${p.file}${p.words ? `, sent with: "${p.words}"` : ", sent without words"}`;
    const latest = (x.pictures ?? []).filter((p) => p.latest), older = (x.pictures ?? []).filter((p) => !p.latest);
    if (latest.length) lines.push(`The user's latest request came with ${latest.length === 1 ? "this picture. Look at it" : "these pictures. Look at them"} before you start:`, ...latest.map(pic));
    if (older.length) lines.push(`Pictures the user sent ${latest.length ? "earlier" : "in this session"} (look at one when the task refers to it):`, ...older.map(pic));
    const attached = (x.files ?? []).filter((f) => f.attached), temp = (x.files ?? []).filter((f) => !f.attached);
    if (attached.length) lines.push(`Files the user attached: ${attached.map((f) => f.file).join(", ")}`);
    if (temp.length) lines.push(`${NAMES[x.tool]}'s own working files from outside the project, copied (plans, scripts, results; read one when it helps):`, ...byFolder(temp));
    if (x.notes?.length && mode === "all" && x.tool !== tool) {
      let used = 0;
      const shown = brief ? [] : x.notes.filter((l) => (used += l.length + 1) <= MAX.indexChars);
      lines.push(`Notes ${NAMES[x.tool]} keeps about this project, with what the user corrected before. They can be out of date: the user's words and the code win. In full in notes/${shown.length < x.notes.length ? ` (all ${x.notes.length} listed in notes/MEMORY.md)` : ""}${shown.length ? ":" : "."}`, ...shown);
    }
    if (lines.length) out.push([`Copies are in ${here}/`, "They are for you to read. Put one in the project only if the user asked for it there.", ...lines].join("\n"));
  }
  return out.length ? `### Passed on with this session\n${out.join("\n")}` : "";
}

/**
 * What a checker needs of it: { pictures: [{ path, name, words }] (those of the latest request first, at most four),
 * files: [{ name, text }] (documents, cut to fit), notes: [line] }. Work that rests on a file only the agents
 * saw was sent back as made up (found for real).
 */
export async function passedOnForCheck(gw, id, { cwd = null } = {}) {
  const none = { pictures: [], files: [], notes: [] };
  if (!gw.stateDir || !id || !existsSync(rootOf(gw, id))) return none;
  const mode = await passOnMode({ cwd, env: gw.env });
  if (mode === "off") return none;
  const parts = readdirSync(rootOf(gw, id)).sort().map((name) => ({ dir: join(rootOf(gw, id), name), x: readIndex(join(rootOf(gw, id), name)) })).filter((p) => p.x);
  const pictures = parts.flatMap(({ dir, x }) => (x.pictures ?? []).map((p) => ({ ...p, path: join(dir, p.file) })))
    .filter((p) => { try { return !/\.pdf$/i.test(p.path) && statSync(p.path).size <= MAX.checkBytes; } catch { return false; } })
    .toSorted((a, b) => b.latest - a.latest).slice(0, 4).map((p) => ({ path: p.path, name: basename(p.file), words: p.words }));
  const files = [];
  let room = MAX.checkChars;
  for (const { dir, x } of parts) for (const f of x.files ?? []) {
    if (room < 200 || !(f.attached || DOCUMENT.test(f.file))) continue;
    const t = smallText(join(dir, f.file), MAX.fileBytes)?.text.trim();
    if (!t) continue;
    const text = t.length > Math.min(room, 3000) ? `${t.slice(0, Math.min(room, 3000))}\n(cut here)` : t;
    room -= text.length;
    files.push({ name: basename(f.file), text });
  }
  let used = 0;
  const notes = mode === "all" ? parts.flatMap(({ x }) => x.notes ?? []).filter((l) => (used += l.length + 1) <= MAX.indexChars) : [];
  return { pictures, files, notes };
}

/** Removes the copies made for a session. */
export function forgetPassedOn(stateDir, id) { if (stateDir && id) rmSync(join(stateDir, "passed-on", id), { recursive: true, force: true }); }
