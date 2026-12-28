#!/usr/bin/env node
// Claude Code's and Codex's PostToolUse hook (D-319): see ../src/hand-over-check.js. Never in the way of the work.
// Arguments: the agent ("claude" or "codex") and the folder of hand-over records.
import { readFileSync } from "node:fs";
import { hookAnswer } from "../src/hand-over-check.js";
try {
  const [tool, dir] = process.argv.slice(2);
  const answer = hookAnswer(JSON.parse(readFileSync(0, "utf8")), { dir, tool });
  if (answer) process.stdout.write(JSON.stringify(answer));
} catch { /* the work goes on */ }
