#!/usr/bin/env node
// Scans what is about to go to git for secrets. Exit 1 on any hit.
//   node scripts/scan-secrets.mjs           staged changes (pre-commit)
//   node scripts/scan-secrets.mjs --push    commits not yet on origin/main (pre-push)
//   node scripts/scan-secrets.mjs --all     every tracked file plus full history
// Never prints a matched value, only the file and the rule name.
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const RULES = [
  ["google-api-key", /AIza[0-9A-Za-z_-]{30,}/],
  ["sk-style-key", /\bsk-(?!\.\.\.)(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/],
  ["bearer-literal", /Bearer\s+[A-Za-z0-9._-]{32,}/],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{30,}/]
];

// Exact values from .env (never printed). Values shorter than 12 chars are ignored.
function envValues() {
  const path = join(root, ".env");
  if (!existsSync(path)) return [];
  const values = [];
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || !/KEY|TOKEN|SECRET|PASSWORD/i.test(m[1])) continue;
    for (const part of m[2].replace(/^["']|["']$/g, "").split(/[,\s;]+/)) {
      if (part.length >= 12) values.push(part);
    }
  }
  return values;
}

// Made-up keys in tests, already in the history of a branch: skipped by their exact value, nothing near it.
const MADE_UP = ["sk-live-" + "0123456789abcdef"];

function scanText(label, text, hits, secrets) {
  for (const v of MADE_UP) text = text.replace(new RegExp(`\\b${v}(?![A-Za-z0-9_-])`, "g"), "made-up");
  for (const [name, re] of RULES) if (re.test(text)) hits.push(`${label}: ${name}`);
  for (const s of secrets) if (text.includes(s)) hits.push(`${label}: value from .env`);
}

const mode = process.argv[2] ?? "--staged";
const secrets = envValues();
const hits = [];

const staged = git("diff", "--cached", "--name-only").split("\n").filter(Boolean);
for (const f of staged) {
  if (f === ".env" || /^\.env\.(?!example$)/.test(f)) hits.push(`${f}: .env file must never be committed`);
}

if (mode === "--staged") {
  scanText("staged diff", git("diff", "--cached", "-U0", "--", ".", ":(exclude)scripts/scan-secrets.mjs"), hits, secrets);
} else if (mode === "--push") {
  let range = "origin/main..HEAD";
  try { git("rev-parse", "--verify", "origin/main"); } catch { range = "HEAD"; }
  scanText(`commits ${range}`, git("log", "-p", range, "--", ".", ":(exclude)scripts/scan-secrets.mjs"), hits, secrets);
} else if (mode === "--all") {
  scanText("history", git("log", "-p", "--all", "--", ".", ":(exclude)scripts/scan-secrets.mjs"), hits, secrets);
  for (const f of git("ls-files").split("\n").filter(Boolean)) {
    if (f === "scripts/scan-secrets.mjs" || !existsSync(join(root, f))) continue;
    scanText(f, readFileSync(join(root, f), "utf8"), hits, secrets);
  }
  const tracked = git("ls-files", ".env").trim();
  if (tracked) hits.push(".env is tracked by git");
}

if (hits.length) {
  console.error(`Secret scan FAILED (${mode}):\n  ${[...new Set(hits)].join("\n  ")}`);
  process.exit(1);
}
console.log(`Secret scan clean (${mode}).`);
