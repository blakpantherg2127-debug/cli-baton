// No connection (D-292). The messages are what the real Claude Code and Codex printed on Windows on
// 2026-12-27 with a host that doesn't exist. Codex never gives up by itself: it held a relay while the
// next agent was ready. Stand-in programs only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyText } from "../src/errors.js";
import { parseCodexEvents } from "../src/adapters/codex.js";
import { createGateway } from "../src/index.js";

const CLAUDE = ["API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)", "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)"];
const WAITING = { type: "error", message: "Reconnecting... waiting for network (Connection failed: error sending request)" };
const answer = (text) => [{ type: "item.completed", item: { type: "agent_message", text } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }];
const lines = (...e) => e.map((x) => JSON.stringify(x)).join("\n");

test("no connection is its own error, and passes by itself", () => {
  for (const m of [...CLAUDE, `codex failed: ${WAITING.message}`, "request failed: EAI_AGAIN"]) assert.deepEqual(classifyText(m), { cls: "transient", code: "NETWORK_UNREACHABLE" }, m);
  assert.equal(classifyText("API Error: 529 Overloaded").code, "BACKEND_UNAVAILABLE");
  assert.equal(classifyText("You've hit your usage limit. Try again at 4:42 AM.").code, "QUOTA_LIMIT");
});

test("Codex that lost its connection for a moment and then finished has finished", () => {
  const r = parseCodexEvents(lines({ type: "thread.started", thread_id: "t" }, WAITING, WAITING, ...answer("Done.")));
  assert.equal(r.error, null);
  assert.equal(r.text, "Done.");
  assert.match(parseCodexEvents(lines(WAITING)).error, /waiting for network/);
  assert.equal(parseCodexEvents(lines(WAITING, { type: "turn.failed", error: { message: "no" } })).error, "no");
});

function machine({ codex, claude }) {
  const d = mkdtempSync(join(tmpdir(), "offline-")), put = (n, t) => { const f = join(d, n); writeFileSync(f, t); return f; };
  const env = { ...process.env, CODEX_BIN: put("codex.mjs", `const a = process.argv.slice(2); if (a[0] !== "exec" || a.includes("--help")) { console.log(a.includes("--version") ? "codex-cli 0.180.0" : "Usage: codex exec [--json]"); process.exit(0); }\n${codex}`),
    CLAUDE_BIN: put("claude.mjs", `const a = process.argv.slice(2); if (a.includes("--version")) { console.log("2.1.358 (Claude Code)"); process.exit(0); } if (a.includes("--help")) { console.log("--output-format"); process.exit(0); }\nconst end = (o) => console.log(JSON.stringify({ type: "result", usage: { input_tokens: 1, output_tokens: 1 }, ...o }));\n${claude}`), CLI_BATON_NETWORK_WAIT_MS: "600" };
  for (const k of ["ANTHROPIC_API_KEY", "CODEX_API_KEY"]) delete env[k];
  const targets = { codex: { adapter: "codex" }, codex2: { adapter: "codex", model: "other" }, claude: { adapter: "claude", model: "opus" }, claude2: { adapter: "claude", model: "sonnet" } };
  return createGateway({ cwd: d, env, stateDir: false, sharedStateDir: false, detect: false, config: { targets, aliases: { a: ["codex", "codex2", "claude"], b: ["claude", "claude2", "codex"] } } });
}

test("Codex waiting for the network is let go, and the next company's agent goes on", { timeout: 40000 }, async () => {
  const gw = await machine({ codex: `setInterval(() => console.log(${JSON.stringify(JSON.stringify(WAITING))}), 100);`, claude: `end({ subtype: "success", is_error: false, result: "from claude" });` });
  try {
    const r = await gw.run("a", "hi");
    assert.equal(r.text, "from claude");
    const st = gw.status().targets;
    for (const id of ["codex", "codex2"]) assert.equal(st.find((t) => t.target === id).code, "NETWORK_UNREACHABLE", `${id} goes over the same connection`);
  } finally { await gw.close(); }
});

test("Claude Code without a connection: its other models aren't tried over the same one", { timeout: 40000 }, async () => {
  const gw = await machine({ claude: `end({ subtype: "success", is_error: true, result: ${JSON.stringify(CLAUDE[0])} }); process.exitCode = 1;`, codex: `for (const e of ${JSON.stringify(answer("from codex"))}) console.log(JSON.stringify(e));` });
  try {
    assert.equal((await gw.run("b", "hi")).text, "from codex");
    assert.equal(gw.status().targets.find((t) => t.target === "claude2").code, "NETWORK_UNREACHABLE");
  } finally { await gw.close(); }
});

test("a short drop that Codex gets over is not ended", { timeout: 40000 }, async () => {
  const gw = await machine({ claude: `end({ subtype: "success", is_error: false, result: "from claude" });`,
    codex: `const w = ${JSON.stringify(JSON.stringify(WAITING))}; console.log(w); setTimeout(() => { console.log(w); console.log(JSON.stringify({ type: "item.started", item: {} })); }, 400); setTimeout(() => console.log(w), 800); setTimeout(() => { for (const e of ${JSON.stringify(answer("from codex"))}) console.log(JSON.stringify(e)); }, 1100);` });
  try { assert.equal((await gw.run("a", "hi")).text, "from codex"); } finally { await gw.close(); }
});
