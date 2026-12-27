// The first save of a folder without git (D-265). On a Windows PC, 3,000 files took 17 seconds: git wrote
// each file as an object file of its own. With core.bigFileThreshold=1 for that one command, git writes them
// all into one pack. These tests hold the speed to its cost: undo still restores every byte, the changes still
// show as text, later saves don't pile up packs, and the setting stays on that one command.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { folderEntry, startJob, endJob, undoJob, diffOf, undoPlan, packsInOneCall } from "../src/plain-folder.js";

const shared = mkdtempSync(join(tmpdir(), "first-save-shared-"));
process.env.CLI_BATON_STATE_DIR = shared;

function put(root, files) { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } }
function all(root, dir = "", out = {}) {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) { const p = dir ? `${dir}/${e.name}` : e.name; if (e.isDirectory()) all(root, p, out); else out[p] = readFileSync(join(root, p)).toString("base64"); }
  return out;
}
const folder = (files) => { const root = join(mkdtempSync(join(tmpdir(), "first-save-")), "Projet été"); mkdirSync(root); put(root, files); return root; };
const loose = (git) => readdirSync(join(git, "objects")).filter((d) => /^[0-9a-f]{2}$/.test(d)).reduce((n, d) => n + readdirSync(join(git, "objects", d)).length, 0);
const packs = (git) => (existsSync(join(git, "objects", "pack")) ? readdirSync(join(git, "objects", "pack")).filter((f) => f.endsWith(".pack")).length : 0);

const large = randomBytes(5 * 1024 * 1024);
const KINDS = {
  "lf.txt": "one\ntwo\nthree\n",
  "crlf.txt": "one\r\ntwo\r\nthree\r\n",
  "mixed.txt": "a\r\nb\nc",
  "no-newline.txt": "last line",
  "empty.txt": "",
  "pic.bin": Buffer.from([0, 13, 10, 255, 10, 0, 26, 13]),
  "large.bin": large,
  "accents/crème brûlée.md": "café\n",
  "accents/日本語.txt": "テキスト\n",
  "a b/[x] (1).txt": "brackets\n"
};

test("the first save writes the folder into one pack, not a file per object (D-265)", async () => {
  const files = { ...KINDS };
  for (let i = 0; i < 300; i++) files[`src/d${i % 10}/f${i}.js`] = `export const n${i} = ${i};\n`.repeat(20);
  const root = folder(files), e = folderEntry(root);
  await startJob(root);
  // Folders (trees) and the two commits are still object files of their own: about 20 here, against 316 before.
  assert.ok(loose(e.git) < 30, `the files' contents are in a pack, not one object file each (${loose(e.git)} object files)`);
  assert.equal(packs(e.git), 1);
  // Only for that one command: git's settings for the history say nothing about it.
  assert.doesNotMatch(readFileSync(join(e.git, "config"), "utf8"), /bigFileThreshold/i);
});

test("undo restores every byte after the fast save: text, CRLF, binary, empty, large and accents in names (D-265)", async () => {
  const root = folder(KINDS), was = all(root);
  await startJob(root);
  // The job changes every kind, adds one of each and deletes one.
  const changed = { "lf.txt": "one\nTWO\nthree\n", "crlf.txt": "one\r\nTWO\r\n", "mixed.txt": "\r\n", "no-newline.txt": "", "empty.txt": "now something\r\n",
    "pic.bin": Buffer.from([255, 0, 13]), "large.bin": Buffer.concat([large.subarray(0, 1000), Buffer.from("changed"), large.subarray(1007)]),
    "accents/crème brûlée.md": "thé\r\n", "new/ñandú.bin": randomBytes(2048), "new/empty": "" };
  put(root, changed);
  rmSync(join(root, "a b/[x] (1).txt"));
  await endJob(root);
  const done = all(root);
  await undoJob(root);
  assert.deepEqual(all(root), was, "every file back as it was, byte for byte");
  await undoJob(root);
  assert.deepEqual(all(root), done, "and the work back, byte for byte");
  await undoJob(root);
  assert.deepEqual(all(root), was);
});

test("the changes still show as text after the fast save, line endings and all (D-265)", async () => {
  const root = folder(KINDS);
  await startJob(root);
  put(root, { "lf.txt": "one\nTWO\nthree\n", "crlf.txt": "one\r\nTWO\r\nthree\r\n", "pic.bin": Buffer.from([255, 0, 13]) });
  rmSync(join(root, "accents/crème brûlée.md"));
  await endJob(root);
  const d = await diffOf(root);
  assert.match(d, /^-two$/m);
  assert.match(d, /^\+TWO$/m);
  assert.match(d, /^-two\r$/m, "a CRLF file's lines keep their CR");
  assert.match(d, /^\+TWO\r$/m);
  assert.match(d, /^-café$/m, "a deleted file, saved only by the first save, shows as text");
  assert.match(d, /Binary files .*pic\.bin.* differ/, "a binary file is still binary");
  assert.doesNotMatch(d, /Binary files .*\.(?:txt|md)/, "no text file shows as binary");
});

test("later saves don't pile up: nothing changed adds no pack, a change adds one, and reading stays as it was (D-265)", async () => {
  const files = {};
  for (let i = 0; i < 200; i++) files[`f${i}.txt`] = `file ${i}\n`;
  const root = folder(files), e = folderEntry(root);
  await startJob(root);
  const first = packs(e.git);
  await undoPlan(root); // saves the folder as it is now: nothing changed
  assert.equal(packs(e.git), first, "a save with nothing changed writes nothing");
  put(root, { "f1.txt": "changed\n", "new.txt": "new\n" });
  await endJob(root);
  assert.equal(packs(e.git), first + 1, "one more pack for the changed files, not one per file");
  for (let i = 0; i < 5; i++) { put(root, { [`f${i}.txt`]: `again ${i}\n` }); await undoPlan(root); }
  assert.ok(packs(e.git) <= first + 6, `one pack per save at most (${packs(e.git)})`);
  assert.ok(loose(e.git) < 40, `the files never land as object files of their own (${loose(e.git)})`);
});

test("the fast save only with a git that keeps one call's files in one pack: 2.37 and later (D-265)", () => {
  for (const v of ["git version 2.37.0", "git version 2.47.1.windows.1", "git version 2.43.0\n", "git version 3.0.0"]) assert.ok(packsInOneCall(v), v);
  for (const v of ["git version 2.36.6", "git version 1.9.5", "", null, "not git"]) assert.ok(!packsInOneCall(v), String(v));
});
