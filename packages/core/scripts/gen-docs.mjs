// Regenerates the error-code table in docs/API.md from src/errors.js. `--check` fails if stale.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ERROR_CODES } from "../src/errors.js";

const file = fileURLToPath(new URL("../../../docs/API.md", import.meta.url));
const doc = readFileSync(file, "utf8");
const table = ["| code | class | hint |", "| --- | --- | --- |", ...Object.entries(ERROR_CODES).map(([c, { cls, hint }]) => `| \`${c}\` | ${cls} | ${hint.replace(/\|/g, "\|")} |`)].join("\n");
const next = doc.replace(/(<!-- ERROR_CODES:BEGIN[^>]*-->)[\s\S]*?(<!-- ERROR_CODES:END -->)/, `$1\n${table}\n$2`);
if (process.argv.includes("--check")) {
  if (next !== doc) { console.error("docs/API.md error-code table is stale: run npm run docs -w cli-baton"); process.exit(1); }
  console.log("docs up to date");
} else { writeFileSync(file, next); console.log("docs/API.md updated"); }
