// Regenerates the error-code table in docs/API.md from src/errors.js, and docs/DONE-AT-A-GLANCE.md
// from docs/DONE.md. `--check` fails if either is stale.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ERROR_CODES } from "../src/errors.js";

const docs = (name) => fileURLToPath(new URL(`../../../docs/${name}`, import.meta.url));

/** The error-code table in docs/API.md, from src/errors.js. */
function apiDoc(doc) {
  const table = ["| code | class | hint |", "| --- | --- | --- |", ...Object.entries(ERROR_CODES).map(([c, { cls, hint }]) => `| \`${c}\` | ${cls} | ${hint.replace(/\|/g, "\|").replaceAll("npx cli-baton", "cli-baton")} |`)].join("\n");
  return doc.replace(/(<!-- ERROR_CODES:BEGIN[^>]*-->)[\s\S]*?(<!-- ERROR_CODES:END -->)/, `$1\n${table}\n$2`);
}

/** Each item's bold lead in the sections of docs/DONE.md, one line each, linked to its section. */
export function glance(done) {
  const sections = [
    ["The short version", "Done only when all of these hold", "the-short-version"],
    ["What it puts right on its own", "After every turn, it puts right on its own", "what-it-puts-right-on-its-own"],
    ["What it reports but doesn't touch", "It names in the summary, for you to review", "what-it-reports-but-doesnt-touch"],
    ["What it can't know", "What it can't know", "what-it-cant-know"],
  ];
  const out = [];
  for (const [title, heading, anchor] of sections) {
    const at = done.indexOf(`\n## ${title}\n`);
    if (at < 0) throw new Error(`docs/DONE.md has no section "${title}"`);
    const end = done.indexOf("\n## ", at + 4);
    const body = done.slice(at, end < 0 ? undefined : end);
    const items = [...body.matchAll(/^(?:\d+\.|-) \*\*(.+?)\*\*/gm)].map((m) => m[1].replace(/[.:,]$/, ""));
    out.push(`**${heading}** ([details](DONE.md#${anchor})):`, "", ...items.map((t, i) => `${body.includes("\n1. **") ? `${i + 1}.` : "-"} ${t[0].toUpperCase()}${t.slice(1)}`), "");
  }
  return out.join("\n").trimEnd();
}
function glanceDoc(doc, done) {
  return doc.replace(/(<!-- DONE_GLANCE:BEGIN[^>]*-->)[\s\S]*?(<!-- DONE_GLANCE:END -->)/, `$1\n${glance(done)}\n$2`);
}

const files = [["API.md", apiDoc], ["DONE-AT-A-GLANCE.md", (d) => glanceDoc(d, readFileSync(docs("DONE.md"), "utf8"))]];
const stale = [];
for (const [name, gen] of files) {
  const doc = readFileSync(docs(name), "utf8"), next = gen(doc);
  if (next === doc) continue;
  stale.push(name);
  if (!process.argv.includes("--check")) writeFileSync(docs(name), next);
}
if (process.argv.includes("--check")) {
  if (stale.length) { console.error(`${stale.map((n) => `docs/${n}`).join(" and ")} ${stale.length === 1 ? "is" : "are"} stale: run npm run docs -w cli-baton`); process.exit(1); }
  console.log("docs up to date");
} else console.log(stale.length ? `${stale.map((n) => `docs/${n}`).join(", ")} updated` : "docs up to date");
