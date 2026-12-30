// Review opens a changed file to show its lines (D-363): only a file the work changed, as text, bounded, with secrets
// hidden; large, binary and generated files stay quick and say what is left out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileDiff } from "../src/file-diff.js";
import { createRedactor } from "../src/redact.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const KEY = ["ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("");

function work() {
  const dir = mkdtempSync(join(tmpdir(), "file diff "));
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "cart.js"), "let items = [];\nexport default items;\n");
  writeFileSync(join(dir, "old.txt"), "going\n");
  writeFileSync(join(dir, "big.txt"), Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n") + "\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "start");
  git(dir, "switch", "-q", "-c", "baton/relay-d1");
  writeFileSync(join(dir, "cart.js"), `let items = [];\nconst token = "${KEY}";\nexport const add = (x) => items.push("<img src=x onerror=alert(1)>");\nexport default items;\n`);
  rmSync(join(dir, "old.txt"));
  writeFileSync(join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 0, 255]));
  writeFileSync(join(dir, "package-lock.json"), "{\n  \"lockfileVersion\": 3\n}\n");
  writeFileSync(join(dir, "big.txt"), Array.from({ length: 5000 }, (_, i) => `new line ${i}`).join("\n") + "\n");
  mkdirSync(join(dir, "a dir")); writeFileSync(join(dir, "a dir", "[ab].js"), "star\n"); writeFileSync(join(dir, "a dir", "a.js"), "plain a\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "work");
  return { repo: dir, into: "main", branch: "baton/relay-d1" };
}

test("a changed file's lines, as text, with a key hidden and markup left as words", async () => {
  const w = work();
  const d = await fileDiff({ ...w, file: "cart.js", redact: createRedactor({ env: {} }) });
  assert.equal(d.ok, true);
  assert.equal(d.kind, "text");
  const lines = d.hunks.flatMap((h) => h.lines);
  assert.ok(lines.some((l) => l.t === "+" && l.text.includes('items.push("<img src=x onerror=alert(1)>")')), "the page gets the text as it is, and sets it as text");
  assert.ok(!JSON.stringify(d).includes(KEY), "the key is hidden");
  assert.equal(d.hidden, 1);
  assert.ok(lines.some((l) => l.t === " " && l.text === "let items = [];"), "with the lines around it");
});

test("added, removed, binary and generated files, and a large one cut with what is left out", async () => {
  const w = work();
  assert.equal((await fileDiff({ ...w, file: "old.txt" })).status, "removed");
  const png = await fileDiff({ ...w, file: "logo.png" });
  assert.equal(png.kind, "binary"); assert.equal(png.status, "added");
  const lock = await fileDiff({ ...w, file: "package-lock.json" });
  assert.equal(lock.kind, "generated"); assert.equal(lock.hunks.length, 0);
  const t = Date.now(), big = await fileDiff({ ...w, file: "big.txt", maxLines: 300 });
  assert.ok(Date.now() - t < 5000);
  assert.equal(big.shown, 300);
  assert.ok(big.left > 4000, `says what is left out: ${big.left}`);
  assert.equal((await fileDiff({ ...w, file: "a dir/[ab].js" })).hunks[0].lines[0].text, "star", "a name with [ ] in it is one file, not a pattern (Windows allows [ ], not *)");
});

test("only a file the work changed: no other file, path or pattern", async () => {
  const w = work();
  for (const file of ["../etc/passwd", "*.js", ":(glob)**", "main.js", "", "cart.js\nx"]) {
    const d = await fileDiff({ ...w, file });
    assert.equal(d.ok, false, file);
  }
});

test("/diff answers with the token, only for finished work it lists, and hides keys", async () => {
  const { serveDashboard } = await import("../src/dashboard.js");
  const { writeRelay } = await import("../src/relay.js");
  const w = work();
  git(w.repo, "switch", "-q", "main");
  writeRelay({ stateDir: join(w.repo, ".clibaton") }, { version: 1, id: "d1", branch: w.branch, into: "main", repo: w.repo, worktree: join(w.repo, "..", "gone"), status: "done", goal: "x", startedAt: Date.now() - 60000, endedAt: Date.now(), turns: [{ n: 1 }], merge: { into: "main", clean: true, conflicts: [] } });
  const home = mkdtempSync(join(tmpdir(), "fd-home-"));
  const gw = { env: { ...process.env, HOME: home }, stateDir: null, sharedDir: mkdtempSync(join(tmpdir(), "fd-s-")), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: createRedactor({ env: {} }), config: { targets: {} }, detected: [] };
  const token = "diff-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [w.repo] });
  const ask = (file, headers = { authorization: `Bearer ${token}` }) => fetch(`${s.url}/diff?project=${encodeURIComponent(w.repo)}&id=d1&file=${encodeURIComponent(file)}`, { headers });
  try {
    assert.equal((await ask("cart.js", {})).status, 401);
    const r = await ask("cart.js");
    const d = await r.json();
    assert.equal(r.status, 200, JSON.stringify(d));
    assert.equal(r.headers.get("content-type"), "application/json");
    assert.ok(!JSON.stringify(d).includes(KEY));
    assert.equal((await ask("../x")).status, 404);
  } finally { await s.close(); }
});

// A private key is many lines, and each line alone looks like nothing: the whole block is hidden, also when the
// changes start in the middle of it.
const PEM = (kind, body) => [`-----${["BEG", "IN"].join("")} ${kind} ${["PRIV", "ATE"].join("")} KEY-----`, ...body, `-----END ${kind} ${["PRIV", "ATE"].join("")} KEY-----`].join("\n");
const bodyLine = (i) => `MIIE${String(i).repeat(4)}vQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7${String(i).padStart(4, "x")}`;

test("a private key in a changed file is hidden as a whole, by the redactor too", async () => {
  const redact = createRedactor({ env: {} });
  const text = `before\n${PEM("RSA", [1, 2, 3, 4, 5, 6].map(bodyLine))}\nafter`;
  const out = redact(text);
  for (const i of [1, 2, 3, 4, 5, 6]) assert.ok(!out.includes(bodyLine(i)), `line ${i} of the key is hidden by the redactor`);
  assert.match(out, /^before\n/); assert.match(out, /\nafter$/);
  assert.ok(!redact(`${PEM("OPENSSH", [1, 2].map(bodyLine)).split("\n").slice(0, 2).join("\n")}`).includes(bodyLine(1)), "a block cut off before its end is hidden to the end");

  const dir = mkdtempSync(join(tmpdir(), "file diff key "));
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  const old = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(bodyLine);
  writeFileSync(join(dir, "deploy.pem"), `${PEM("RSA", old)}\n`);
  writeFileSync(join(dir, "id.txt"), "x\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "start");
  git(dir, "switch", "-q", "-c", "baton/relay-k");
  writeFileSync(join(dir, "deploy.pem"), `${PEM("RSA", old.map((l, i) => (i === 7 ? bodyLine(99) : l)))}\n`); // a change in the middle
  writeFileSync(join(dir, "id.txt"), `x\n${PEM("EC", [21, 22, 23, 24, 25, 26].map(bodyLine))}\n`);
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "work");
  for (const file of ["deploy.pem", "id.txt"]) {
    const d = await fileDiff({ repo: dir, into: "main", branch: "baton/relay-k", file, redact });
    assert.equal(d.ok, true);
    const all = JSON.stringify(d);
    for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 21, 22, 23, 24, 25, 26, 99]) assert.ok(!all.includes(bodyLine(i)), `${file}: line ${i} of a key is not shown`);
    assert.ok(d.hidden > 0, "and it says that something was hidden");
  }
});
