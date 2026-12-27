#!/usr/bin/env node
// How long the first save of a folder without git takes (D-265), on this machine.
//   node bench/first-save.mjs [--files 3000]
// Makes a folder of small text files in a temp folder, then times git's save of them with and without
// core.bigFileThreshold=1 (the same update-index call cli-baton makes), and cli-baton's own first save
// (startJob), which uses the fast one on git 2.37 and later. Nothing outside the temp folder is touched.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2), n = Number(args[args.indexOf("--files") + 1] || 3000);
const root = mkdtempSync(join(tmpdir(), "first-save-bench-")), dir = join(root, "folder");
process.env.CLI_BATON_STATE_DIR = join(root, "state");
const files = [];
for (let i = 0; i < n; i++) {
  const f = `src/d${i % 60}/file${i}.js`;
  mkdirSync(join(dir, `src/d${i % 60}`), { recursive: true });
  writeFileSync(join(dir, f), `// file ${i}\n${"export const value = 'some ordinary source text';\n".repeat(30)}`);
  files.push(f);
}
const time = (label, extra) => {
  const git = join(root, `git-${label}`);
  spawnSync("git", ["init", "-q", "--bare", git]);
  const t0 = process.hrtime.bigint();
  const r = spawnSync("git", [`--git-dir=${git}`, `--work-tree=${dir}`, ...extra, "update-index", "--add", "-z", "--stdin"], { input: files.map((f) => `${f}\0`).join(""), env: { ...process.env, GIT_INDEX_FILE: join(git, "bench.index") } });
  const s = Number(process.hrtime.bigint() - t0) / 1e9;
  if (r.status !== 0) throw new Error(String(r.stderr));
  return s;
};
try {
  console.log(`${spawnSync("git", ["--version"], { encoding: "utf8" }).stdout.trim()}, ${n} files`);
  console.log(`git, as before:                 ${time("plain", []).toFixed(2)} s`);
  console.log(`git, core.bigFileThreshold=1:    ${time("fast", ["-c", "core.bigFileThreshold=1"]).toFixed(2)} s`);
  const { startJob } = await import("../src/plain-folder.js");
  const t0 = Date.now();
  await startJob(dir);
  console.log(`cli-baton's first save (all of it): ${((Date.now() - t0) / 1000).toFixed(2)} s`);
} finally { rmSync(root, { recursive: true, force: true }); }
