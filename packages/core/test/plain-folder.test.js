// D-260: a relay in a folder without git. cli-baton keeps a history of its own in its state folder, adds
// nothing to the folder, and can put it back exactly as it was when the limit hit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, rmSync, appendFileSync, symlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname, parse } from "node:path";
import { execFileSync } from "node:child_process";
import { inGit, folderEntry, hiddenHistory, gitArgs, projectStateDir, refusal, scan, startJob, endJob, changesOf, undoPlan, undoJob, dropOld, reopenJob } from "../src/plain-folder.js";
import { runProcess } from "../src/process.js";
import { notTheSessions } from "../src/relay.js";

const shared = mkdtempSync(join(tmpdir(), "plain-shared-"));
process.env.CLI_BATON_STATE_DIR = shared;
const folder = (files = {}) => {
  const root = join(mkdtempSync(join(tmpdir(), "plain-")), "my récipes [new]");
  mkdirSync(root);
  put(root, files);
  return root;
};
function put(root, files) { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } }
/** Every file under the folder, with its bytes. */
function all(root, dir = "", out = {}) {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) { const p = dir ? `${dir}/${e.name}` : e.name; if (e.isDirectory()) all(root, p, out); else out[p] = readFileSync(join(root, p)).toString("latin1"); }
  return out;
}
const START = { "index.html": "<h1>hi</h1>\r\n<p>two</p>\r\n", "mixed.txt": "a\r\nb\nc", "pic.bin": Buffer.from([0, 13, 10, 255, 10, 0]), "notes/día [1].md": "café\n", "old.txt": "keep me\n", ".env": "KEY=1\n", "node_modules/x/index.js": "x\n", ".gitattributes": "* text=auto eol=lf\n", ".gitignore": "secret-plan.txt\n", "secret-plan.txt": "mine\n" };
const work = (root) => { put(root, { "index.html": "<h1>new</h1>\n", "added/deep/new.txt": "new\n", "run.log": "log\n" }); rmSync(join(root, "old.txt")); rmSync(join(root, "secret-plan.txt")); };

test("undo puts every file back byte for byte, removes what was added, and leaves nothing in the folder", async () => {
  const root = folder(START), was = all(root);
  assert.equal(inGit(root), false);
  assert.equal(hiddenHistory(root), null);
  await startJob(root);
  assert.deepEqual(all(root), was, "starting changes nothing: no .git, no .clibaton");
  work(root);
  await endJob(root);
  const c = await changesOf(root);
  assert.deepEqual(c.files.map((f) => `${f.status} ${f.path}`).sort(), ["A added/deep/new.txt", "A run.log", "D old.txt", "D secret-plan.txt", "M index.html"]);
  assert.deepEqual(c.notCovered, []);
  const u = await undoJob(root);
  assert.deepEqual([u.restored.length, u.removed.length, u.kept], [3, 2, []]);
  assert.deepEqual(all(root), was);
  assert.equal(existsSync(join(root, "added")), false, "folders it made are gone too");
});

test("an undo can be taken back, and undone again", async () => {
  const root = folder(START), was = all(root);
  await startJob(root); work(root); await endJob(root);
  const done = all(root);
  await undoJob(root);
  assert.equal((await changesOf(root)).undone, true);
  await undoJob(root);
  assert.deepEqual(all(root), done);
  assert.equal((await changesOf(root)).undone, false);
  await undoJob(root);
  assert.deepEqual(all(root), was);
});

test("a file edited since the job ended is kept and named, unless you say to replace it", async () => {
  const root = folder(START);
  await startJob(root); work(root); await endJob(root);
  appendFileSync(join(root, "index.html"), "mine\n");
  put(root, { "added/deep/new.txt": "mine now\n", "my-own.txt": "made afterwards\n" });
  assert.deepEqual((await undoPlan(root)).edited.sort(), ["added/deep/new.txt", "index.html"]);
  const u = await undoJob(root);
  assert.deepEqual(u.kept.sort(), ["added/deep/new.txt", "index.html"]);
  assert.equal(readFileSync(join(root, "index.html"), "utf8"), "<h1>new</h1>\nmine\n");
  assert.equal(readFileSync(join(root, "old.txt"), "utf8"), "keep me\n", "the rest is undone");
  assert.equal(existsSync(join(root, "run.log")), false);
  assert.equal(existsSync(join(root, "my-own.txt")), true, "a file of yours is never removed");

  const again = folder(START), was = all(again);
  await startJob(again); work(again); await endJob(again);
  appendFileSync(join(again, "index.html"), "mine\n");
  assert.deepEqual((await undoJob(again, { replace: true })).kept, []);
  assert.deepEqual(all(again), was);
  await undoJob(again);
  assert.equal(readFileSync(join(again, "index.html"), "utf8"), "<h1>new</h1>\nmine\n", "even a replaced edit comes back");
});

test("keys are never saved, and a changed one is named as something undo can't restore", async () => {
  const root = folder({ ...START, "deploy/server.pem": "PRIVATE-PEM", "id_rsa": "PRIVATE-RSA", "credentials.json": "PRIVATE-CRED", ".env.local": "PRIVATE-ENV" });
  await startJob(root);
  put(root, { ".env": "KEY=2\n", "index.html": "x\n", "new.key": "PRIVATE-NEW" });
  await endJob(root);
  const c = await changesOf(root);
  assert.deepEqual(c.files.map((f) => f.path), ["index.html"]);
  assert.deepEqual(c.notCovered.map((n) => n.path).sort(), [".env", "new.key"]);
  await undoJob(root);
  assert.equal(readFileSync(join(root, ".env"), "utf8"), "KEY=2\n");
  // Nothing of them is anywhere in the history: every object is read back.
  const h = hiddenHistory(root), git = (...a) => execFileSync("git", [`--git-dir=${h.git}`, ...a], { encoding: "latin1", maxBuffer: 1e8 });
  const objects = git("cat-file", "--batch-all-objects", "--batch-check=%(objecttype) %(objectname)").split("\n").filter((l) => l.startsWith("blob")).map((l) => git("cat-file", "blob", l.split(" ")[1]));
  assert.ok(objects.length > 3);
  for (const o of objects) assert.doesNotMatch(o, /PRIVATE|KEY=/);
});

test("an inner git project is left out, and named when the job changed it", async () => {
  const root = folder(START), inner = join(root, "lib"), git = (...a) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...a], { cwd: inner, encoding: "utf8" });
  put(inner, { "a.txt": "a\n" });
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "x");
  await startJob(root);
  await endJob(root);
  assert.deepEqual((await changesOf(root)).notCovered, []);
  await startJob(root);
  put(inner, { "a.txt": "changed\n" });
  await endJob(root);
  const c = await changesOf(root);
  assert.deepEqual(c.files, []);
  assert.deepEqual(c.notCovered.map((n) => [n.path, n.why]), [["lib", "a git project of its own"]]);
  assert.equal(hiddenHistory(inner), null, "git in there is its own");
});

test("the agent may run git init in the folder: the history isn't mixed up with it, and it is named", async () => {
  const root = folder(START), was = all(root);
  await startJob(root); work(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  assert.ok(hiddenHistory(root), "while the job runs, the hidden history still counts");
  await endJob(root);
  assert.equal(hiddenHistory(root), null, "afterwards the folder is what it is: a git repository");
  assert.deepEqual((await changesOf(root)).notCovered.map((n) => n.path), [".git"]);
  await undoJob(root);
  const now = all(root);
  for (const f of Object.keys(now)) if (f.startsWith(".git/")) delete now[f];
  assert.deepEqual(now, was);
});

test("the relay's git calls reach the hidden history, with the session's own edits uncommitted", async () => {
  const root = folder(START), sub = join(root, "notes");
  const git = async (cwd, ...args) => { const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 30000 }); return `${r.stdout}`.trim(); };
  assert.deepEqual(gitArgs(root, ["status"]), ["status"], "a folder nothing was started in is left alone");
  await startJob(root, { edited: [join(root, "index.html"), "gone.txt"] });
  assert.equal(await git(root, "status", "--porcelain"), "?? index.html");
  assert.match(await git(sub, "ls-files"), /1/, "from a folder inside it too");
  assert.equal(await git(root, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(await git(root, "log", "--format=%an"), "cli-baton");
  assert.equal(projectStateDir(root), folderEntry(root).state);
  assert.equal(projectStateDir(process.cwd()), join(process.cwd(), ".clibaton"));
});

test("a folder reached through a link: what the session edited is still told apart, under either name, and so is a deleted file's folder", async () => {
  const root = folder(START), link = join(mkdtempSync(join(tmpdir(), "plain-link-")), "linked");
  symlinkSync(root, link, "junction");
  const status = async (cwd) => (await runProcess({ bin: "git", args: ["status", "--porcelain"], cwd, timeoutMs: 30000 })).stdout.trim();
  for (const [cwd, named] of [[root, link], [link, root], [link, link]]) {
    await startJob(cwd, { edited: [join(named, "index.html"), join(named, "gone", "away.txt")] });
    assert.equal(await status(cwd), "?? index.html", `opened as ${cwd}, recorded as ${named}`);
    await endJob(cwd);
  }
  // In a git project too: its own files were taken for the user's, and the pickup refused.
  const records = [{ type: "file", path: join(link, "index.html") }, { type: "file", path: join(link, "gone", "away.txt") }];
  assert.deepEqual(notTheSessions(root, ["index.html", "gone/away.txt", "mine.txt"], records, "claude"), ["mine.txt"]);
});

test("the person's own git settings don't change what is saved or stop it", async () => {
  const home = mkdtempSync(join(tmpdir(), "plain-gitcfg-")), cfg = join(home, "gitconfig"), root = folder(START), was = all(root), old = process.env.GIT_CONFIG_GLOBAL;
  writeFileSync(join(home, "ignore"), "*.html\n");
  writeFileSync(cfg, `[core]\n\tautocrlf = true\n\thooksPath = ${home.replace(/\\/g, "/")}\n\texcludesFile = ${join(home, "ignore").replace(/\\/g, "/")}\n[commit]\n\tgpgsign = true\n[init]\n\tdefaultBranch = trunk\n`);
  process.env.GIT_CONFIG_GLOBAL = cfg;
  try { await startJob(root); work(root); await endJob(root); await undoJob(root); assert.deepEqual(all(root), was); }
  finally { if (old == null) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = old; }
});

test("folders that hold everything are refused, and a folder in one of them isn't", () => {
  const h = homedir();
  for (const d of [parse(process.cwd()).root, h, dirname(h), join(h, "Desktop"), join(h, "Documents"), join(h, "Downloads"), join(h, "OneDrive", "Desktop")]) assert.ok(refusal(d), d);
  for (const d of [join(h, "Desktop", "recipes"), join(h, "recipes")]) assert.equal(refusal(d), null, d);
});

test("too much to save is refused with the reason, and nothing is started", async () => {
  const root = folder({ "a.txt": "a", "b.txt": "b", "c.txt": "c" });
  await assert.rejects(startJob(root, { limits: { files: 2 } }), /more than 2 files/);
  await assert.rejects(startJob(root, { limits: { bytes: 2 } }), /too big/);
  assert.equal(hiddenHistory(root), null);
  // A single large file is only noted.
  const s = await scan(root, { bigFile: 0 });
  assert.deepEqual([s.files.length, s.notSaved.length], [0, 3]);
});

test("build output counts as such only beside the project file that makes it", async () => {
  const root = folder({ "bin/tool.sh": "x", "out/page.html": "x", "app/package.json": "{}", "app/dist/a.js": "x", "app/src.js": "x", "rust/Cargo.toml": "", "rust/target/x": "x", "py/env/pyvenv.cfg": "", "py/env/x.py": "x", ".venv/x": "x" });
  assert.deepEqual((await scan(root)).files.sort(), ["app/package.json", "app/src.js", "bin/tool.sh", "out/page.html", "rust/Cargo.toml"]);
});

test("a second job starts from the folder as it is then, and undo goes back to that", async () => {
  const root = folder(START);
  await startJob(root); work(root); await endJob(root);
  const second = all(root);
  await startJob(root); put(root, { "index.html": "again\n", "z.txt": "z" }); await endJob(root);
  await undoJob(root);
  assert.deepEqual(all(root), second);
});

test("a job whose process was killed can still be undone", async () => {
  const root = folder(START), was = all(root);
  await startJob(root); work(root);
  const c = await changesOf(root);
  assert.equal(c.files.length, 5);
  await undoJob(root);
  assert.deepEqual(all(root), was);
});

test("the history goes 30 days after the job ended, not before, and only what is cli-baton's", async () => {
  const root = folder(START), other = join(shared, "folders", "not-ours");
  await startJob(root); await endJob(root);
  mkdirSync(other, { recursive: true });
  assert.deepEqual(dropOld(shared, Date.now() + 29 * 86400000), []);
  assert.ok(dropOld(shared, Date.now() + 31 * 86400000).length >= 1);
  assert.equal(existsSync(folderEntry(root).dir), false);
  assert.equal(existsSync(other), true);
  await assert.rejects(changesOf(root), /nothing to show/);
});

test("a killed job doesn't keep a folder that became the person's own git project", async () => {
  const root = folder(START), e = folderEntry(root);
  await startJob(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  assert.ok(hiddenHistory(root));
  const meta = JSON.parse(readFileSync(e.file, "utf8"));
  meta.job.at -= 4 * 86400000;
  writeFileSync(e.file, JSON.stringify(meta));
  assert.equal(hiddenHistory(root), null);
  assert.equal(projectStateDir(root), join(root, ".clibaton"));
  reopenJob(root);
  assert.ok(hiddenHistory(root), "resumed by hand, it goes on");
});
