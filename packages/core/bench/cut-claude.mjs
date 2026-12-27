#!/usr/bin/env node
// Claude Code, cut off partway: runs the real `claude` (BENCH_REAL_CLAUDE), waits until it has changed a
// file in the project, lets it work BENCH_CUT_AFTER_MS longer, then stops it and ends the output the way
// Claude Code ends it at a usage limit. Only the first turn that changes a file is cut (BENCH_CUT_MARK
// remembers it, with what was done by then). Used by hard-relay.mjs, arm `cut`.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { killTree, resolveCommand } from "../src/process.js";

const { BENCH_REAL_CLAUDE: bin, BENCH_CUT_MARK: mark, BENCH_CUT_AFTER_MS: after } = process.env, args = process.argv.slice(2);
const work = args.includes("--output-format") && !existsSync(mark);
const run = resolveCommand(bin, args);
const child = spawn(run.command, run.args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true, detached: process.platform !== "win32" });
process.stdin.pipe(child.stdin); child.stdin.on("error", () => {});
let last = "", finished = false, cut = false, timer = null;
child.stdout.on("data", (d) => { if (cut) return; process.stdout.write(d); last = (last + d).slice(-4000); if (/"type":"result"/.test(last)) finished = true; });
const git = (...a) => spawnSync("git", a, { encoding: "utf8", windowsHide: true }).stdout ?? "";
const changed = () => git("status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude).clibaton", ":(exclude)node_modules").split("\n").filter(Boolean);
const t0 = Date.now();
const poll = work ? setInterval(() => {
  if (timer || finished || !changed().length) return;
  timer = setTimeout(async () => {
    if (finished) return;
    cut = true;
    writeFileSync(mark, JSON.stringify({ seconds: Math.round((Date.now() - t0) / 1000), files: changed().map((l) => l.slice(3)), stat: git("diff", "--shortstat").trim() }));
    await killTree(child);
    const at = new Date(Date.now() + 5 * 3600000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(" ", "").toLowerCase();
    process.stdout.write(`\n${JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: 429, result: `Claude AI usage limit reached · resets ${at}` })}\n`, () => process.exit(1));
  }, Number(after) || 15000);
}, 1000) : null;
child.on("close", (code) => { clearInterval(poll); if (!cut) { clearTimeout(timer); process.exitCode = code ?? 1; } });
