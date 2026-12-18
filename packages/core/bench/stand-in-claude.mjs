#!/usr/bin/env node
// A stand-in for the `claude` CLI, for checking the real-agent path of bench/real-repos.mjs end to
// end without a signed-in Claude Code: `CLAUDE_BIN=bench/stand-in-claude.mjs` (executable). It answers
// --version and --help like Claude Code, finds the bench task whose goal opens the prompt, writes
// the task's reference solution and prints a stream-json result. Its runs prove the plumbing
// (the relay drives the CLI, reads its output, verifies and judges the result), never what a real
// agent can do, so a result made with it must never be reported as a real-agent number.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.0 (Claude Code)"); process.exit(0); }
if (args.includes("--help") || args.includes("-h")) { console.log("Usage: claude [options] [prompt]\n  -p, --print\n  --output-format <format>  text, json or stream-json\n  --verbose\n  --resume <id>\n  --model <model>\n  --dangerously-skip-permissions"); process.exit(0); }

const stdin = !process.stdin.isTTY ? await new Promise((res) => { let s = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (d) => (s += d)); process.stdin.on("end", () => res(s)); }) : "";
const prompt = [stdin, ...args].join("\n");
const { tasks } = JSON.parse(readFileSync(join(HERE, "real-repos", "tasks.json"), "utf8"));
const task = tasks.find((t) => prompt.includes(t.goal));
const solExt = (file) => ([".go", ".py"].includes(extname(file)) ? extname(file) : ".js");
let text = "I couldn't tell which task this is, so I changed nothing.";
if (task) {
  const parts = task.parts ? task.parts.map((p, i) => ({ ...p, solution: `${task.id}.${i + 1}${solExt(p.file)}` })) : [{ file: task.file, before: task.before, solution: `${task.id}${solExt(task.file)}` }];
  for (const p of parts) {
    const f = join(process.cwd(), p.file), code = readFileSync(join(HERE, "real-repos", "solutions", p.solution), "utf8"), src = readFileSync(f, "utf8");
    if (src.includes(code.trim())) continue;
    writeFileSync(f, p.before ? src.replace(p.before, `${code}${p.before}`) : `${src.trimEnd()}\n${code}`);
  }
  text = `Done: ${task.id}.`;
}
const id = "stand-in-0000";
const result = { type: "result", subtype: "success", is_error: false, result: text, session_id: id, usage: { input_tokens: 1, output_tokens: 1 } };
// `--output-format json` prints the result alone, as one object; stream-json prints one event a line.
const format = args[args.indexOf("--output-format") + 1];
if (args.includes("--output-format") && format === "json") console.log(JSON.stringify(result));
else {
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: id, model: "stand-in", claude_code_version: "2.1.0" }));
  console.log(JSON.stringify(result));
}
