// Trying to make Keep it and Undo it lose something (D-367). Each case builds a small random repository and a random
// situation around a finished task, then keeps the work and takes it back out, sometimes stopping at a step (as a
// crash or a power cut would) and starting again. After each action:
//   - every byte the person hadn't saved is still there: unsaved and staged changes, untracked and ignored files,
//     files inside a submodule, and an unsaved deletion stays deleted;
//   - git isn't in the middle of anything;
//   - nothing is left in the folder that wasn't the person's before (git status shows no new path);
//   - a refusal changed nothing at all: files, index and branches;
//   - what the record says matches the branches.
// A case is fixed by its seed, so a failure is printed with the seed that repeats it.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, lstatSync, readlinkSync, rmSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { keepWork, undoKeep, finishHalfway, stopsForTests } from "../../src/keep.js";

const WIN = process.platform === "win32", FOLD = WIN || process.platform === "darwin";
const same = (p) => (FOLD ? p.toLowerCase() : p);
const hash = (b) => createHash("sha1").update(b).digest("hex");

/** A small fast generator of numbers in [0, 1), fixed by its seed. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

class Stop extends Error {}

const NAMES = ["cart.js", "Cart.js", "notes.md", "read me.txt", "Café.txt", "src/a b.js", "src/Ünï.js", "src/deep/x.txt", "docs/guide.md", "data.bin", "local.env", "out.log", "notes", "notes/part.md", "lib/one.js", "lib", "app part/main.js", "app part/Read Me.md"];
const WORDS = ["cart", "price", "total", "date", "zero", "refund", "line", "item", "café", "über", "größe", "日付"];

export async function runCase(seed, { stops = true, keep: keepDir = false } = {}) {
  const r = rng(seed), story = [];
  const chance = (p) => r() < p, int = (a, b) => a + Math.floor(r() * (b - a + 1)), pick = (a) => a[Math.floor(r() * a.length)];
  const say = (s) => story.push(s);
  const base = mkdtempSync(join(tmpdir(), "keep fuzz é "));
  const home = join(base, "home"); mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_TERMINAL_PROMPT: "0", CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex") };
  const g = (cwd, ...a) => execFileSync("git", a, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  const gb = (cwd, ...a) => execFileSync("git", a, { cwd, env, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  const tryG = (cwd, ...a) => { try { return g(cwd, ...a); } catch { return null; } };
  const content = (name) => {
    if (name.endsWith(".bin")) return Buffer.from(Array.from({ length: int(4, 40) }, () => int(0, 255)));
    const eol = chance(0.25) ? "\r\n" : "\n", n = int(1, 6);
    return Array.from({ length: n }, () => Array.from({ length: int(1, 5) }, () => pick(WORDS)).join(" ")).join(eol) + (chance(0.85) ? eol : "");
  };
  const stat = (p) => { try { return lstatSync(p); } catch { return null; } };
  /** Writes a file where the folder allows it (no parent that is a file, not over a folder). */
  const put = (top, path, data) => {
    const segs = path.split("/");
    for (let i = 1; i < segs.length; i++) { const s = stat(join(top, ...segs.slice(0, i))); if (s && !s.isDirectory()) return false; }
    const s = stat(join(top, path));
    if (s && s.isDirectory()) return false;
    mkdirSync(join(top, dirname(path)), { recursive: true });
    writeFileSync(join(top, path), data);
    return true;
  };
  const tracked = (cwd) => g(cwd, "ls-files", "-z", "-s").split("\0").filter(Boolean).map((l) => ({ mode: l.split(" ")[0], path: l.slice(l.indexOf("\t") + 1) })).filter((x) => x.mode !== "160000" && x.mode !== "120000" && !/^\.git(?:ignore|attributes|modules)$/.test(x.path)).map((x) => x.path);

  /** Changes made on a branch, as an agent or a person would: change, add, delete, rename case, file to folder and back. */
  const ops = (cwd, n, who) => {
    for (let i = 0; i < n; i++) {
      const files = tracked(cwd), kind = pick(["modify", "modify", "add", "add", "delete", "case", "toFolder", "toFile"]);
      if (kind === "modify" && files.length) { const f = pick(files); if (put(cwd, f, content(f))) say(`${who} changes ${f}`); }
      else if (kind === "add") { const f = pick(NAMES); if (!files.some((x) => same(x) === same(f)) && put(cwd, f, content(f))) say(`${who} adds ${f}`); }
      else if (kind === "delete" && files.length > 1) { const f = pick(files); g(cwd, "rm", "-q", "-f", "--", f); say(`${who} deletes ${f}`); }
      else if (kind === "case" && files.length) {
        const f = pick(files), base = f.split("/").pop(), to = `${f.slice(0, f.length - base.length)}${base[0] === base[0].toUpperCase() ? base[0].toLowerCase() : base[0].toUpperCase()}${base.slice(1)}`;
        if (to !== f && !files.some((x) => x === to) && tryG(cwd, "mv", "-f", "--", f, to) !== null) say(`${who} renames ${f} to ${to}`);
      } else if (kind === "toFolder" && files.length) {
        const f = pick(files.filter((x) => !x.includes("/")).concat(files.slice(0, 1)));
        g(cwd, "rm", "-q", "-f", "--", f);
        if (put(cwd, `${f}/inner.txt`, content("inner.txt"))) say(`${who} makes ${f} a folder`);
      } else if (kind === "toFile") {
        const dirs = [...new Set(files.filter((x) => x.includes("/")).map((x) => x.split("/")[0]))];
        if (dirs.length) { const d = pick(dirs); g(cwd, "rm", "-r", "-q", "-f", "--", d); rmSync(join(cwd, d), { recursive: true, force: true }); if (put(cwd, d, content(d))) say(`${who} makes ${d} a file`); }
      }
    }
    g(cwd, "add", "-A");
    g(cwd, "commit", "-q", "--allow-empty", "--no-verify", "-m", `${who}: ${int(1, 999)}`);
  };

  // The project.
  const root = join(base, "my shop"); mkdirSync(root);
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "core.autocrlf", "false");
  if (chance(0.7)) { writeFileSync(join(root, ".gitignore"), "*.log\nlocal.env\n"); say("ignores *.log and local.env"); }
  if (chance(0.25)) { writeFileSync(join(root, ".gitattributes"), "*.txt text eol=crlf\n"); say(".txt files are CRLF in the folder"); }
  const sub = chance(0.2) ? "app part" : null;
  for (const f of [...new Set(Array.from({ length: int(3, 7) }, () => pick(NAMES)).concat(sub ? ["app part/main.js"] : []))]) put(root, f, content(f));
  if (!WIN && chance(0.15)) { symlinkSync("cart.js", join(root, "link.js")); say("a link to cart.js"); }
  g(root, "add", "-A"); g(root, "commit", "-q", "--no-verify", "-m", "start");
  if (chance(0.15)) {
    const lib = join(base, "lib repo"); mkdirSync(lib);
    g(lib, "init", "-q", "-b", "main"); writeFileSync(join(lib, "lib.txt"), "lib\n"); g(lib, "add", "-A"); g(lib, "commit", "-q", "-m", "lib");
    if (tryG(root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "vendor/lib") !== null) { g(root, "commit", "-q", "--no-verify", "-m", "a submodule"); say("a submodule in vendor/lib"); }
  }
  const baseSha = g(root, "rev-parse", "HEAD").trim();
  const branch = "baton/relay-f1", inPlace = chance(0.45);
  const projectPath = inPlace && sub && existsSync(join(root, sub)) ? join(root, sub) : root;
  say(inPlace ? `work done in place${projectPath !== root ? ", the project in a subfolder" : ""}` : "work done in a worktree");
  let st;
  const onMain = (fn) => { const wt = join(base, `main-${int(1, 1e6)}`); g(root, "worktree", "add", "-q", wt, "main"); fn(wt); rmSync(wt, { recursive: true, force: true }); g(root, "worktree", "prune"); };
  if (inPlace) {
    g(root, "switch", "-q", "-c", branch);
    ops(root, int(1, 2), "the session that stopped");
    const left = g(root, "rev-parse", "HEAD").trim();
    for (let i = int(1, 2); i > 0; i--) ops(root, int(1, 3), "the agent");
    if (chance(0.4)) onMain((wt) => { for (let i = int(1, 2); i > 0; i--) ops(wt, int(1, 2), "the person, on main"); });
    st = { version: 1, branch, base: baseSha, startBranch: "main", status: "done", goal: "Fuzz", pickedUp: { tool: "claude", left: { commit: left } } };
  } else {
    const wt = join(base, "wt");
    g(root, "worktree", "add", "-q", "-b", branch, wt, "main");
    for (let i = int(1, 3); i > 0; i--) ops(wt, int(1, 4), "the agent");
    if (chance(0.4)) {
      for (let i = int(1, 2); i > 0; i--) ops(root, int(1, 2), "the person, on main");
      if (chance(0.4)) { if (tryG(wt, "merge", "-q", "--no-edit", "main") !== null) { say("the agent merges main in"); if (chance(0.5)) ops(wt, int(1, 2), "the agent"); } else tryG(wt, "merge", "--abort"); }
    }
    rmSync(wt, { recursive: true, force: true }); g(root, "worktree", "prune");
    st = { version: 1, id: "f1", branch, base: baseSha, into: "main", repo: root, worktree: wt, worktreeRemoved: true, status: "done", goal: "Fuzz" };
  }
  if (chance(0.12) && tryG(root, "sparse-checkout", "set", "--no-cone", "/*", "!/docs/") !== null) say("a sparse checkout without docs/");
  let remote = null;
  if (chance(0.3)) { remote = join(base, "remote.git"); g(base, "init", "-q", "--bare", remote); g(root, "remote", "add", "origin", remote); }

  /** What the person has that isn't saved in git, as they have it now. */
  const workAdds = () => { const tip = g(root, "rev-parse", branch).trim(); return g(root, "diff-tree", "-r", "--no-renames", "--name-status", "-z", "main", tip).split("\0").filter(Boolean).reduce((o, x, i, a) => (i % 2 === 0 && x === "A" ? [...o, a[i + 1]] : o), []); };
  const personUnsaved = (label) => {
    const files = tracked(root);
    if (files.length && chance(0.5)) { const f = pick(files); if (stat(join(root, f))?.isFile() && put(root, f, content(f))) say(`${label}: changes ${f}, not saved`); }
    if (files.length && chance(0.3)) { const f = pick(files); if (stat(join(root, f))?.isFile() && put(root, f, content(f))) { g(root, "add", "-f", "--sparse", "--", f); say(`${label}: stages a change to ${f}`); if (chance(0.5) && put(root, f, content(f))) say(`${label}: and changes it again`); } }
    if (files.length && chance(0.15)) { const f = pick(files); if (stat(join(root, f))?.isFile()) { rmSync(join(root, f)); say(`${label}: deletes ${f}, not saved`); } }
    if (chance(0.5)) { const adds = workAdds(), f = adds.length && chance(0.4) ? pick(adds) : pick(NAMES); if (!files.some((x) => same(x) === same(f)) && !stat(join(root, f)) && put(root, f, content(f))) say(`${label}: a new file ${f} of their own`); }
    if (chance(0.3)) { const f = pick(["local.env", "out.log", "notes/out.log"]); if (!files.includes(f) && !stat(join(root, f)) && put(root, f, content(f))) say(`${label}: ${f}, which git ignores`); }
    if (existsSync(join(root, "vendor/lib/lib.txt")) && chance(0.3)) { writeFileSync(join(root, "vendor/lib/lib.txt"), content("lib.txt")); say(`${label}: changes a file in the submodule`); }
  };

  /** Everything the checks need: each file's bytes, the index, the branches, and what git status lists. */
  const snap = () => {
    const disk = new Map();
    const walk = (rel) => {
      for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
        if (e.name === ".git") continue;
        const p = rel ? `${rel}/${e.name}` : e.name;
        if (e.isSymbolicLink()) disk.set(same(p), { p, h: `link:${readlinkSync(join(root, p))}` });
        else if (e.isDirectory()) walk(p);
        else disk.set(same(p), { p, h: hash(readFileSync(join(root, p))) });
      }
    };
    walk("");
    const index = new Map(g(root, "ls-files", "-s", "-z").split("\0").filter(Boolean).map((l) => [same(l.slice(l.indexOf("\t") + 1)), l.slice(0, l.indexOf("\t"))]));
    const refs = g(root, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads").trim();
    const head = (tryG(root, "symbolic-ref", "-q", "HEAD") ?? "").trim() || g(root, "rev-parse", "HEAD").trim();
    const items = [], paths = new Set();
    const parts = g(root, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none").split("\0");
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i], f = e.split(" ");
      if (!e) continue;
      if (e[0] === "1" || e[0] === "2" || e[0] === "u") {
        const path = f.slice(e[0] === "1" ? 8 : e[0] === "2" ? 9 : 10).join(" ");
        if (e[0] === "2") i++;
        if (f[2][0] === "S") { paths.add(same(path)); continue; } // a submodule: its files are below
        paths.add(same(path));
        const [x, y] = f[1];
        if (y !== ".") items.push(y === "D" ? { kind: "deleted", path } : { kind: "changed", path, h: disk.get(same(path))?.h });
        if (x !== ".") items.push({ kind: "staged", path, entry: index.get(same(path)) ?? null });
      } else if (e[0] === "?" || e[0] === "!") {
        const path = e.slice(2);
        if (e[0] === "?") paths.add(same(path.replace(/\/$/, "")));
        const under = path.endsWith("/") ? [...disk.values()].filter((d) => d.p.startsWith(path)) : [disk.get(same(path))].filter(Boolean);
        for (const d of under) items.push({ kind: e[0] === "?" ? "untracked" : "ignored", path: d.p, h: d.h });
      }
    }
    // Files inside a submodule are the person's too, whatever its own git says.
    for (const [k, d] of disk) if (/^vendor\/lib\//.test(k)) items.push({ kind: "in the submodule", path: d.p, h: d.h });
    return { disk, index, refs, head, items, paths };
  };
  const middle = () => {
    const gd = g(root, "rev-parse", "--absolute-git-dir").trim();
    return ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "index.lock", "BISECT_LOG"].filter((f) => existsSync(join(gd, f)));
  };
  const problems = [];
  const fail = (what) => problems.push(what);
  const check = (when, before, { refused = false, edits = new Map(), left = [] } = {}) => {
    const now = snap();
    for (const m of middle()) fail(`${when}: git is in the middle of something (${m})`);
    for (const it of before.items) {
      const k = same(it.path);
      if (edits.has(k)) continue;
      const d = now.disk.get(k);
      if (it.kind === "deleted") { if (d) fail(`${when}: ${it.path}, deleted and not saved, is back`); continue; }
      if (it.kind === "staged") { if ((now.index.get(k) ?? null) !== it.entry) fail(`${when}: what was staged of ${it.path} is gone (${it.entry} → ${now.index.get(k) ?? "nothing"})`); continue; }
      if (!it.h) continue;
      if (!d) fail(`${when}: ${it.path} (${it.kind}) is gone`);
      else if (d.h !== it.h) fail(`${when}: ${it.path} (${it.kind}) changed`);
    }
    for (const [k, h] of edits) { const d = now.disk.get(k); if (!d || d.h !== h) fail(`${when}: ${k}, changed by the person after the stop, ${d ? "changed" : "is gone"}`); }
    const named = (p) => edits.has(p) || left.some((l) => p === l || p.startsWith(`${l}/`) || l.startsWith(`${p}/`));
    for (const p of now.paths) if (!before.paths.has(p) && !named(p.replace(/\/$/, ""))) fail(`${when}: ${p} is left changed or new in the folder`);
    if (refused) {
      if (now.refs !== before.refs || now.head !== before.head) fail(`${when}: a refusal moved a branch`);
      for (const [k, d] of before.disk) if (now.disk.get(k)?.h !== d.h) fail(`${when}: a refusal changed ${d.p}`);
      for (const k of now.disk.keys()) if (!before.disk.has(k)) fail(`${when}: a refusal added ${now.disk.get(k).p}`);
      for (const [k, e] of before.index) if (now.index.get(k) !== e) fail(`${when}: a refusal changed the index at ${k}`);
    }
    return now;
  };
  const consistent = (when) => {
    const into = g(root, "rev-parse", "main").trim();
    if (box.st.kept && tryG(root, "merge-base", "--is-ancestor", box.st.kept.after, into) === null) fail(`${when}: the record says kept, and main doesn't have it`);
    if (box.st.keeping || box.st.undoing) fail(`${when}: the record still says a step is under way`);
  };

  const box = { st };
  let n = 0, stopAt = -1, stopped = false;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  box.save = (next) => { if (n++ === stopAt) { stopped = true; throw new Stop(); } box.st = clone(next); };
  /** At a stop in a step that writes files, some of them were written first, as an interrupted checkout leaves them. */
  const partial = ({ cwd, args }) => {
    const target = args[0] === "merge" ? args.at(-1) : args[0] === "switch" ? `refs/heads/${args.at(-1)}` : args[0] === "read-tree" ? args.at(-1) : null;
    if (!target) return;
    const from = g(cwd, "rev-parse", "HEAD").trim(), to = tryG(cwd, "rev-parse", target)?.trim();
    if (!to) return;
    const top = g(cwd, "rev-parse", "--show-toplevel").trim();
    const ch = g(top, "diff-tree", "-r", "--no-renames", "--name-status", "-z", from, to).split("\0").filter(Boolean);
    const skip = new Set(g(top, "ls-files", "-t", "-z").split("\0").filter((l) => l.startsWith("S ")).map((l) => l.slice(2)));
    for (let i = 0; i + 1 < ch.length; i += 2) {
      const s = ch[i], p = ch[i + 1];
      if (skip.has(p) || !chance(0.5)) continue;
      if (s === "D") { const f = join(top, p); if (stat(f)?.isFile()) rmSync(f); }
      else { const data = tryG(top, "cat-file", "--filters", `${to}:${p}`) === null ? null : gb(top, "cat-file", "--filters", `${to}:${p}`); if (data && put(top, p, data)) say(`  (the stop left ${p} written)`); }
    }
  };
  const hook = async (x) => { if (n++ === stopAt) { stopped = true; partial(x); throw new Stop(); } };

  const act = async (kind) => {
    const before = snap();
    stopAt = stops && chance(0.5) ? int(0, 6) : -1; n = 0; stopped = false;
    stopsForTests(hook);
    let res = null;
    try { res = await (kind === "Keep it" ? keepWork : undoKeep)(box.st, projectPath, { save: box.save, env }); }
    catch (e) { if (!(e instanceof Stop)) { stopsForTests(null); throw e; } }
    finally { stopsForTests(null); }
    if (!stopped) {
      say(`${kind}: ${res.ok ? res.text : `refused: ${res.why}`}`);
      check(kind, before, { refused: !res.ok });
      consistent(kind);
      return res;
    }
    say(`${kind}: stopped at step ${stopAt}`);
    // The person may change things before the next start; then the next start finishes it or puts it back, and it
    // can stop there too.
    const edits = new Map();
    if (chance(0.3)) {
      const files = tracked(root).filter((f) => stat(join(root, f))?.isFile());
      for (const f of [pick(files)].filter(Boolean)) { const data = content(f); if (put(root, f, data)) { edits.set(same(f), hash(data)); say(`the person changes ${f} after the stop`); } }
    }
    for (let tries = 0; ; tries++) {
      stopAt = tries === 0 && chance(0.3) ? int(0, 4) : -1; n = 0; stopped = false;
      stopsForTests(hook);
      try { const f = await finishHalfway(box.st, projectPath, { save: box.save, env }); say(`the next start: ${f ?? "nothing to do"}`); break; }
      catch (e) { if (!(e instanceof Stop)) throw e; say(`the next start stopped at step ${stopAt}`); }
      finally { stopsForTests(null); }
      if (tries > 3) { fail("the next start never ends"); break; }
    }
    const left = box.st.stopped?.left ?? [];
    // Left as the person's: what they changed, or a folder or a file that holds or stands where it is.
    const near = (p) => [...edits.keys()].some((k) => k === same(p) || k.startsWith(`${same(p)}/`) || same(p).startsWith(`${k}/`));
    for (const p of left) if (!near(p)) fail(`${kind}, stopped: ${p} was left as the person's, and the person never changed it`);
    check(`${kind}, stopped and started again`, before, { edits, left: left.map(same) });
    consistent(`${kind}, stopped`);
    return { ok: Boolean(kind === "Keep it" ? box.st.kept : !box.st.kept), stopped: true };
  };

  try {
    personUnsaved("before Keep it");
    const k = await act("Keep it");
    if (box.st.kept) {
      if (chance(0.4)) { const f = pick(NAMES); if (!stat(join(root, f)) && put(root, f, content(f))) { g(root, "add", "-f", "--sparse", "--", f); g(root, "commit", "-q", "--no-verify", "-m", "mine after"); say(`the person commits ${f} after it`); } }
      if (remote && chance(0.6)) { g(root, "push", "-q", "origin", "main"); say("main is pushed"); }
      if (chance(0.4)) personUnsaved("before Undo it");
      if (chance(0.12) && tryG(root, "switch", "-q", "-c", "elsewhere") !== null) say("the person goes to another branch");
      await act("Undo it");
    }
    void k;
  } catch (e) {
    fail(`it threw: ${e?.stack ?? e}`);
  }
  if (!problems.length && !keepDir) rmSync(base, { recursive: true, force: true });
  return { seed, ok: !problems.length, problems, story, dir: problems.length ? base : null };
}
