#!/usr/bin/env node
// Folds changes/*.md into CHANGELOG.md and docs/DECISIONS.md (D-201): each pull request writes its own
// file there, so open pull requests never conflict in those two files. Usage: node scripts/fold-changes.mjs [--check]
import { readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const dNum = (text) => Number((/\*\*D-(\d+)\b/.exec(text) ?? [])[1] ?? Infinity);

/** Reads the pending files: [{ file, changelog: string[], decision: string|null }], decisions in D order. */
export function pendingChanges(root) {
  const dir = join(root, "changes");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").sort().map((f) => {
    const text = readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n");
    const [head, ...rest] = text.split(/^## Decision\s*$/m);
    const changelog = head.split("\n").filter((l) => l.trim()).map((l) => l.trimEnd());
    const decision = rest.length ? rest.join("").trim() : null;
    return { file: f, changelog, decision };
  });
}

/** Folds them in. Returns what was folded; with check, changes nothing. */
export function foldChanges(root, { check = false } = {}) {
  const items = pendingChanges(root);
  if (!items.length) return { folded: [] };
  const clPath = join(root, "CHANGELOG.md"), dPath = join(root, "docs", "DECISIONS.md");
  let cl = readFileSync(clPath, "utf8").replace(/\r\n/g, "\n");
  const lines = items.flatMap((i) => i.changelog);
  // Into the newest section's "### cli-baton" list (or right under the newest version heading).
  const at = /^### cli-baton\n/m.exec(cl) ?? /^## .+\n\n?/m.exec(cl);
  if (!at) throw new Error("CHANGELOG.md has no version section to add to");
  const pos = at.index + at[0].length;
  cl = cl.slice(0, pos) + lines.map((l) => `${l}\n`).join("") + cl.slice(pos);
  let dec = readFileSync(dPath, "utf8").replace(/\r\n/g, "\n").replace(/\n*$/, "\n");
  const decisions = items.map((i) => i.decision).filter(Boolean).sort((a, b) => dNum(a) - dNum(b));
  for (const d of decisions) dec += `\n${d}\n`;
  if (!check) {
    writeFileSync(clPath, cl);
    writeFileSync(dPath, dec);
    for (const i of items) rmSync(join(root, "changes", i.file));
  }
  return { folded: items.map((i) => i.file), lines: lines.length, decisions: decisions.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const r = foldChanges(root, { check: process.argv.includes("--check") });
  console.log(r.folded.length ? `${process.argv.includes("--check") ? "Would fold" : "Folded"} ${r.folded.length} file(s): ${r.lines} changelog line(s), ${r.decisions} decision(s).` : "Nothing pending in changes/.");
}
