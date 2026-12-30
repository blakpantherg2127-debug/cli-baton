// scripts/measure-hand-over.mjs: run on someone's real sessions, it prints numbers and fixed labels only,
// never a word, name or path from a session (D-351). Fed made-up secrets, none of them comes out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "measure-hand-over.mjs");
const SECRETS = ["globexshop", "ledgerapp", "miraside", "invoicesweb", "storefront", "Globex", "globex", "ledger", "Quarterly", "invoices", "MiraOstby", "mira", "hunter2", "sk-EXAMPLE", "secret-launch", "Storefront", "q3-numbers", "supersecretvalue"];

function made(home) {
  const w = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };
  const project = join(home, "work", "globex-storefront");
  mkdirSync(project, { recursive: true });
  const t = (i) => `2026-12-20T10:0${i}:00.000Z`;
  // A Claude Code session with made-up secrets in prompts, answers, paths and tool calls.
  const claude = [
    { type: "user", sessionId: "s1", cwd: project, timestamp: t(0), message: { role: "user", content: "Migrate the Globex invoices to the new ledger; the key is sk-EXAMPLE-0000 and the password hunter2." } },
    { type: "assistant", sessionId: "s1", cwd: project, timestamp: t(1), message: { role: "assistant", model: "claude-x", content: [{ type: "text", text: "Reading billing/ledger-sync.ts and Quarterly Forecast.xlsx for Globex." }, { type: "tool_use", id: "a", name: "Edit", input: { file_path: join(project, "billing", "ledger-sync.ts"), old_string: "globex old", new_string: "globex new" } }] } },
    { type: "user", sessionId: "s1", cwd: project, timestamp: t(2), message: { role: "user", content: "Decided: keep the Globex invoices in q3-numbers.csv. Next, the Storefront checkout." } },
    { type: "assistant", sessionId: "s1", cwd: project, timestamp: t(3), message: { role: "assistant", model: "claude-x", content: [{ type: "text", text: "Done with the ledger for MiraOstby; left: the Storefront checkout." }] } },
  ];
  w(join(home, ".claude", "projects", "-work-globex-storefront", "s1.jsonl"), claude.map((r) => JSON.stringify(r)).join("\n") + "\n");
  // A relay cli-baton ran on that project: the session it handed over, the hand-over, the next agent's turn.
  const state = join(home, "state");
  w(join(state, "relays.json"), JSON.stringify({ relays: { [`${project}#r1`]: { cwd: project, id: "r1", at: 1 } } }));
  w(join(project, ".clibaton", "relays", "r1.json"), JSON.stringify({ id: "r1", worktree: true, sessionId: "relay-r1", status: "done", branch: "cli-baton/globex", turns: [] }));
  const relay = [
    { type: "session", spec: "cli-baton-session/1", id: "relay-r1", created: t(0) },
    { type: "turn", ts: t(0), role: "user", text: "Migrate the Globex invoices to the new ledger." },
    { type: "turn", ts: t(1), role: "assistant", text: "Changed billing/ledger-sync.ts for Globex; decided to keep q3-numbers.csv.", actor: { tool: "claude" } },
    { type: "workspace", ts: t(2), branch: "cli-baton/globex", changedFiles: [{ path: "billing/ledger-sync.ts", status: "M" }, { path: "docs/globex-notes.md", status: "M" }],
      diff: "diff --git a/billing/ledger-sync.ts b/billing/ledger-sync.ts\n--- a/billing/ledger-sync.ts\n+++ b/billing/ledger-sync.ts\n@@ -1 +1 @@\n-globex old ledger\n+globex new ledger with Quarterly totals\n"
        + "diff --git a/docs/globex-notes.md b/docs/globex-notes.md\n--- a/docs/globex-notes.md\n+++ b/docs/globex-notes.md\n@@ -1 +1,3 @@\n-old\n+Globex invoices go to the ledger\n+MiraOstby owns secret-launch\n+more\n" },
    { type: "handoff", ts: t(3), from: "claude", to: "codex", source: "skeleton", tokens: 1234 },
    { type: "turn", ts: t(3), role: "user", text: "Finish the Globex task." },
    { type: "turn", ts: t(4), role: "assistant", text: "Opened billing/ledger-sync.ts and finished the ledger.", actor: { tool: "codex", target: "codex" } },
    { type: "workspace", ts: t(5), commands: [{ command: "sed -n 1,40p billing/ledger-sync.ts", exitCode: 0 }], fileChanges: [{ path: "billing/ledger-sync.ts", kind: "update" }] },
  ];
  w(join(project, ".clibaton", "sessions", "relay-r1.jsonl"), relay.map((r) => JSON.stringify(r)).join("\n") + "\n");
  // The other agents' folders, with made-up secrets as values and as keys.
  w(join(home, ".local", "share", "opencode", "storage", "session", "globex-storefront", "ses_1.json"), JSON.stringify({ id: "ses_1", title: "Globex invoices", directory: project, time: { created: 1, updated: 2 }, GlobexStorefront: { a: 1 } }));
  w(join(home, ".pi", "agent", "sessions", "--work-globex-storefront--", "2026-12-20.jsonl"), [{ type: "session", cwd: project }, { type: "message", message: { role: "user", content: [{ type: "text", text: "Globex ledger, password hunter2" }] } }].map((r) => JSON.stringify(r)).join("\n") + "\n");
  w(join(home, ".gemini", "tmp", "a1b2c3d4e5f6a7b8", "chats", "session-globex.json"), JSON.stringify({ sessionId: "x", projectHash: "a1b2c3d4e5f6a7b8", messages: [{ type: "user", content: "Globex Quarterly ledger" }], [join(project, "billing")]: "TRUST", "mira@example.com": { token: "supersecretvalue" } }));
  // A map from project names to folders: lower-case names that read like field names, still left out.
  w(join(home, ".gemini", "projects.json"), JSON.stringify({ projects: { globexshop: "/a", ledgerapp: "/b", miraside: "/c", invoicesweb: "/d", storefront: "/e" } }));
  w(join(home, ".gemini", "antigravity", "conversations", "globex-1.pb"), "binary Globex ledger");
  w(join(home, ".gemini", "antigravity", "brain", "globex", "task.md"), "# Globex ledger for MiraOstby");
  return { project, state };
}

function run(home, state, args) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CLI_BATON_STATE_DIR: state, XDG_DATA_HOME: join(home, ".local", "share") }, timeout: 60000 });
  return r;
}

const LABEL = /^[a-z0-9 .,;:%()<>{}\[\]|#*\/_-]*$/i;
function noneOf(out) {
  for (const s of SECRETS) assert.ok(!out.includes(s), `it printed "${s}":\n${out}`);
  for (const line of out.split("\n")) assert.match(line, LABEL, `a line with more than numbers and labels: ${line}`);
}

test("the numbers of a hand-over: parts in tokens, what the raw turns repeat, which diff files the next agent opened", () => {
  const home = mkdtempSync(join(tmpdir(), "measure-"));
  const { state } = made(home);
  const r = run(home, state, ["--relays", "--claude", "5", "--codex", "5"]);
  assert.equal(r.status, 0, r.stderr);
  noneOf(r.stdout + r.stderr);
  // One relay and one Claude Code session, each a row with its parts in tokens.
  const rows = r.stdout.split("\n").filter((l) => /^(relay|claude|codex) \d+/.test(l));
  assert.equal(rows.length, 2, r.stdout);
  const relay = rows.find((l) => l.startsWith("relay"));
  for (const part of ["turns", "structured", "raw-turns", "diff", "total", "raw-said", "diff-files", "diff-opened"]) assert.match(relay, new RegExp(`${part} \\d`), relay);
  // Of the two changed files, the next agent opened one: the bigger part of the diff, not all of it.
  assert.match(relay, /diff-files 2/);
  const opened = Number(relay.match(/diff-opened (\d+)%/)[1]);
  assert.ok(opened > 0 && opened < 100, relay);
  assert.match(relay, /sent 1234/);
});

test("the shape of what OpenCode, Pi, Gemini CLI and Antigravity keep: kinds, keys and types, no values", () => {
  const home = mkdtempSync(join(tmpdir(), "measure-"));
  const { state } = made(home);
  const r = run(home, state, ["--shape"]);
  assert.equal(r.status, 0, r.stderr);
  noneOf(r.stdout + r.stderr);
  for (const agent of ["opencode", "pi", "gemini", "antigravity"]) assert.match(r.stdout, new RegExp(`^${agent}: `, "m"));
  // Key names the agents use are kept; values, and keys that are paths, emails or appear once, are not.
  assert.match(r.stdout, /title: string/);
  assert.match(r.stdout, /messages: \[/);
  assert.match(r.stdout, /\.jsonl/);
  assert.match(r.stdout, /\.pb/);
});

test("--shape joins the same table of many databases into one line, with how many databases", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const home = mkdtempSync(join(tmpdir(), "measure-"));
  const { state } = made(home);
  // Found for real: one block per database, 4,162 lines.
  for (let i = 0; i < 3; i++) {
    const dir = join(home, ".gemini", "antigravity", "workspaces", `globex-${i}`);
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "state.db"));
    db.exec("CREATE TABLE items (key TEXT, value BLOB)");
    for (let n = 0; n <= i; n++) db.prepare("INSERT INTO items VALUES (?, ?)").run(`Globex-${n}`, "MiraOstby");
    db.close();
  }
  const r = run(home, state, ["--shape", "antigravity"]);
  assert.equal(r.status, 0, r.stderr);
  noneOf(r.stdout + r.stderr);
  const lines = r.stdout.split("\n").filter((l) => /\btable\b.* items\b/.test(l));
  assert.equal(lines.length, 1, r.stdout);
  assert.match(lines[0], /in 3 databases, 1-3 rows \(6 in all\), columns key text, value blob/);
});
