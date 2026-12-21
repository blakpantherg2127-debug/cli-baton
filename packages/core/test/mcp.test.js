// Milestone 3: the MCP server (stdio, JSON-RPC 2.0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runMcpServer, toolDefinitions, callTool, MCP_PROTOCOL_VERSIONS } from "../src/mcp.js";
import { createGateway, GatewayError } from "../src/index.js";
import { fakeAdapter, createFakeCli } from "../src/testing/index.js";

const BIN = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));

function harness({ respond, allowAgent = false, stateDir = false } = {}) {
  const a = fakeAdapter({ id: "fa", respond: respond ?? ((req) => (req.schema ? '{"answer":5}' : `echo: ${req.messages.at(-1).content}`)) });
  const down = fakeAdapter({ id: "down", respond: () => { throw new GatewayError("usage limit reached, resets in 2h", { code: "QUOTA_LIMIT" }); } });
  const input = new PassThrough(), output = new PassThrough();
  const replies = new Map(), waiters = new Map();
  let buf = "";
  output.setEncoding("utf8");
  output.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      replies.set(m.id, m); waiters.get(m.id)?.(m);
    }
  });
  const done = runMcpServer({ input, output, allowAgent, log: () => {}, gatewayOptions: { config: { targets: { t: { adapter: "fa" }, d: { adapter: "down" } }, aliases: { best: ["d", "t"] } }, adapters: [a, down], detect: false, stateDir, sharedStateDir: false, env: {} } });
  let id = 0;
  const request = (method, params) => new Promise((res) => { const rid = ++id; waiters.set(rid, res); input.write(JSON.stringify({ jsonrpc: "2.0", id: rid, method, params }) + "\n"); });
  const notify = (method, params) => input.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  return { request, notify, close: async () => { input.end(); await done; }, raw: (line) => input.write(line + "\n"), lastId: () => id };
}

test("initialize negotiates the protocol version; tools/list lists eight tools", async () => {
  const h = harness();
  assert.equal((await h.request("tools/list", {})).error.code, -32002, "not initialized yet");
  const init = await h.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "cli-baton");
  assert.ok(init.result.capabilities.tools);
  h.notify("notifications/initialized");
  const unknownVersion = await h.request("initialize", { protocolVersion: "1999-01-01" });
  assert.equal(unknownVersion.result.protocolVersion, MCP_PROTOCOL_VERSIONS[0]);
  const list = await h.request("tools/list", {});
  assert.deepEqual(list.result.tools.map((t) => t.name), ["baton_run", "baton_handoff", "baton_pickup", "baton_history", "baton_sessions", "baton_status", "baton_quota", "baton_events"]);
  for (const t of list.result.tools) assert.equal(t.inputSchema.type, "object");
  assert.deepEqual((await h.request("ping", {})).result, {});
  assert.equal((await h.request("nope/method", {})).error.code, -32601);
  await h.close();
});

test("baton_run with failover, schema, and errors as tool results with a hint", async () => {
  const h = harness();
  await h.request("initialize", { protocolVersion: "2025-11-25" });
  const r = await h.request("tools/call", { name: "baton_run", arguments: { model: "best", prompt: "hello" } });
  assert.equal(r.result.isError, undefined);
  assert.equal(r.result.structuredContent.text, "echo: hello");
  assert.equal(r.result.structuredContent.target, "t");
  assert.deepEqual(r.result.structuredContent.attempts.map((a) => [a.target, a.outcome, a.code]), [["d", "error", "QUOTA_LIMIT"], ["t", "ok", null]]);
  assert.match(r.result.content[0].text, /answered by t/);
  const s = await h.request("tools/call", { name: "baton_run", arguments: { model: "@t", prompt: "2+3", schema: { type: "object", properties: { answer: { type: "integer" } } } } });
  assert.deepEqual(s.result.structuredContent.data, { answer: 5 });
  const bad = await h.request("tools/call", { name: "baton_run", arguments: { model: "nope", prompt: "x" } });
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.structuredContent.error.code, "UNKNOWN_MODEL");
  assert.match(bad.result.content[0].text, /hint:/);
  const agent = await h.request("tools/call", { name: "baton_run", arguments: { model: "@t", prompt: "edit", mode: "agent" } });
  assert.equal(agent.result.isError, true);
  assert.match(agent.result.content[0].text, /--allow-agent/);
  await h.close();
});

test("sessions, notes and handoff through MCP", async () => {
  const dir = mkdtempSync(join(tmpdir(), "clibaton-mcp-"));
  const seen = [];
  const h = harness({ stateDir: dir, respond: (req) => { seen.push(req.prompt); return "ok"; } });
  await h.request("initialize", {});
  await h.request("tools/call", { name: "baton_run", arguments: { model: "@d", prompt: "x", sessionId: "s" } }); // fails, no turn written
  await h.request("tools/call", { name: "baton_run", arguments: { model: "@t", prompt: "The deadline is March 3.", sessionId: "s" } });
  const note = await h.request("tools/call", { name: "baton_sessions", arguments: { action: "note", sessionId: "s", kind: "decision", text: "Never touch billing" } });
  assert.match(note.result.content[0].text, /pinned decision/);
  const list = await h.request("tools/call", { name: "baton_sessions", arguments: { action: "list" } });
  assert.deepEqual(list.result.structuredContent.sessions.map((x) => x.id), ["s"]);
  const get = await h.request("tools/call", { name: "baton_sessions", arguments: { action: "get", sessionId: "s" } });
  assert.equal(get.result.structuredContent.turns, 2);
  const handoff = await h.request("tools/call", { name: "baton_handoff", arguments: { sessionId: "s" } });
  assert.match(handoff.result.content[0].text, /Never touch billing/);
  const exp = await h.request("tools/call", { name: "baton_sessions", arguments: { action: "export", sessionId: "s" } });
  assert.match(exp.result.content[0].text, /cli-baton\/session\/1/);
  const missing = await h.request("tools/call", { name: "baton_handoff", arguments: { sessionId: "nope", to: "t", prompt: "x" } });
  assert.equal(missing.result.isError, true);
  await h.close();
});

test("status, quota and cancellation", async () => {
  let release;
  const h = harness({ respond: (req, n, ctx) => new Promise((res, rej) => { release = res; ctx.signal.addEventListener("abort", () => rej(new GatewayError("cancelled", { code: "CANCELLED" }))); }) });
  await h.request("initialize", {});
  const st = await h.request("tools/call", { name: "baton_status", arguments: {} });
  assert.deepEqual(st.result.structuredContent.targets.map((t) => t.target), ["t", "d"]);
  const q = await h.request("tools/call", { name: "baton_quota", arguments: { refresh: false } });
  assert.ok(Array.isArray(q.result.structuredContent.providers));
  const pending = h.request("tools/call", { name: "baton_run", arguments: { model: "@t", prompt: "slow" } });
  await new Promise((r) => setTimeout(r, 50));
  h.notify("notifications/cancelled", { requestId: h.lastId(), reason: "user" });
  const r = await pending;
  assert.equal(r.result.isError, true);
  assert.equal(r.result.structuredContent.error.code, "CANCELLED");
  await h.close();
});

test("agent mode is offered only with --allow-agent", async () => {
  assert.ok(!("mode" in toolDefinitions().find((t) => t.name === "baton_run").inputSchema.properties));
  assert.ok("mode" in toolDefinitions({ allowAgent: true }).find((t) => t.name === "baton_run").inputSchema.properties);
  const gw = await createGateway({ config: { targets: {} }, detect: false, stateDir: false, sharedStateDir: false, env: {} });
  assert.equal((await callTool(gw, "nope", {})).isError, true);
  await gw.close();
});

test("the real `cli-baton mcp` process speaks clean stdio (fake claude backend)", async () => {
  const fake = createFakeCli();
  const dir = mkdtempSync(join(tmpdir(), "clibaton-mcpcli-"));
  const cfg = join(dir, "clibaton.config.json");
  writeFileSync(cfg, JSON.stringify({ targets: { c: { adapter: "claude", model: "haiku", bin: fake.bin } } }));
  const child = spawn(process.execPath, [BIN, "mcp", "--config", cfg], { cwd: dir, env: { ...process.env, ...fake.env, FAKE_CLI_KIND: "claude", CLAUDE_BIN: fake.bin }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let out = "";
  child.stdout.setEncoding("utf8");
  const next = () => new Promise((res) => { const on = () => { const i = out.indexOf("\n"); if (i >= 0) { const line = out.slice(0, i); out = out.slice(i + 1); child.stdout.off("data", h); res(JSON.parse(line)); } }; const h = (c) => { out += c; on(); }; child.stdout.on("data", h); on(); });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }) + "\n");
  assert.equal((await next()).result.serverInfo.name, "cli-baton");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "baton_run", arguments: { model: "@c", prompt: "hi" } } }) + "\n");
  const r = await next();
  assert.match(r.result.structuredContent.text, /fake claude: hi/);
  child.stdin.end();
  const code = await new Promise((res) => child.on("close", res));
  assert.equal(code, 0);
});
