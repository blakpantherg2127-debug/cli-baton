#!/usr/bin/env node
// Claude Code's UserPromptSubmit hook (D-230): see ../src/restart-check.js. Never in the way of a prompt.
import { readFileSync } from "node:fs";
import { restartAnswer } from "../src/restart-check.js";
try {
  const answer = restartAnswer(JSON.parse(readFileSync(0, "utf8")));
  if (answer) process.stdout.write(JSON.stringify(answer));
} catch { /* the prompt goes through */ }
