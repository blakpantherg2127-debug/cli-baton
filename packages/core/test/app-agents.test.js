// The app's Agents page (D-399): the same order as `cli-baton models`, in the same file; what each agent does;
// whether cli-baton notices its limit; adding an OpenCode model asks it one question first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway } from "../src/index.js";
import { createFakeCli } from "../src/testing/index.js";
import { agentsOrder, findAgents, saveAgentsOrder } from "../src/app-agents.js";
import { continuationTargets } from "../src/continue.js";
import { readModelOrder } from "../src/model-order.js";
import { openCodeDbPath } from "../src/opencode-db.js";
import { serveDashboard } from "../src/dashboard.js";

const ALL = ["deepseek/deepseek-v4-pro", "deepseek/deepseek-flash", "opencode/big-pickle", "google/gemini-flash-latest", "groq/openai/gpt-oss"];

/** A machine with fake Claude Code, Gemini CLI and OpenCode, and an OpenCode history of two models. */
async function machine() {
  const fake = createFakeCli();
  const root = mkdtempSync(join(tmpdir(), "pick-"));
  const env = { ...process.env, ...fake.env, XDG_DATA_HOME: join(root, "data"), CLI_BATON_STATE_DIR: join(root, "state"), CLI_BATON_NO_TIP: "1", CLAUDE_BIN: fake.bin, GEMINI_CLI_BIN: fake.bin, OPENCODE_BIN: fake.bin, USERPROFILE: root, HOME: root };
  delete env.OPENCODE_MODEL;
  mkdirSync(join(root, "data", "opencode"), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(openCodeDbPath(env));
  db.exec("CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT); CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);");
  for (const [id, title] of [["mine", "Fix the build"], ["ours", "cli-baton"]]) db.prepare("INSERT INTO session VALUES (?,?)").run(id, title);
  let n = 0;
  const said = (session, model, extra = {}) => { const [providerID, modelID] = model.split("/"); n++; db.prepare("INSERT INTO message VALUES (?,?,?,?)").run(`m${n}`, session, 1797760800000 + n, JSON.stringify({ role: "assistant", providerID, modelID, finish: "stop", ...extra })); };
  said("mine", "opencode/big-pickle");
  said("mine", "deepseek/deepseek-v4-pro");
  said("mine", "google/no-key", { finish: undefined, error: { name: "ProviderAuthError" } });
  said("ours", "deepseek/deepseek-flash");
  db.close();
  mkdirSync(join(root, "work"));
  const open = () => createGateway({ env, cwd: join(root, "work"), detect: { adapters: ["claude", "gemini-cli", "opencode"] } });
  return { env, root, open };
}

test("the list says what each agent does, never Ready for one that won't get work, and whether its limit is noticed", async () => {
  const m = await machine();
  const gw = await m.open();
  try {
    const v = await agentsOrder(gw);
    const claude = v.order.find((r) => r.adapter === "claude");
    assert.equal(claude.doesLine, "Finishes tasks");
    assert.equal(claude.limit, "noticed");
    assert.match(claude.limitLine, /notices by itself/);
    // OpenCode isn't used until it is added: each model used lately is offered, with what it costs.
    const oc = v.more.filter((r) => r.adapter === "opencode");
    assert.deepEqual(oc.map((r) => r.model), ["deepseek/deepseek-v4-pro", "opencode/big-pickle"]);
    for (const r of oc) { assert.equal(r.doesLine, "Not used yet"); assert.equal(r.ref, `opencode:${r.model}`); assert.equal(r.limit, "not-yet"); }
    assert.match(oc[0].warning, /your own account in OpenCode: it can cost money/);
    assert.equal(oc[1].warning, null, "OpenCode's own free model costs nothing");
    const gemini = [...v.order, ...v.more, ...v.checkOnly].find((r) => r.adapter === "gemini-cli");
    assert.equal(gemini.limit, "never");
    assert.match(gemini.limitLine, /can't notice it.*cli-baton continue/);
    for (const r of [...v.order, ...v.more, ...v.checkOnly]) assert.doesNotMatch(`${r.doesLine} ${r.limitLine}`, /\bReady\b/);
  } finally { await gw.close(); }
});

test("saved from the page, the order is the terminal's: moved, left out, an OpenCode model added after one question", async () => {
  const m = await machine();
  const gw = await m.open();
  const asked = [];
  const adapter = { invoke: async (req) => { asked.push(req.target.model); if (/google/.test(req.target.model)) throw new Error("opencode: Google Generative AI API key is missing. (not signed in)"); return { text: "ready" }; } };
  try {
    const v = await agentsOrder(gw);
    const claude = v.order.find((r) => r.adapter === "claude").ref, gemini = v.order.find((r) => r.adapter === "gemini-cli")?.ref;
    // Found by part of its name in OpenCode's whole list.
    const found = await findAgents(gw, "gpt-oss", { models: async () => ALL });
    assert.deepEqual(found.map((r) => r.ref), ["opencode:groq/openai/gpt-oss"]);
    const r = await saveAgentsOrder(gw, { order: ["opencode:groq/openai/gpt-oss", claude, "opencode:google/gemini-flash-latest", "opencode:deepseek/deepseek-v4-pro"], skip: gemini ? [gemini] : [] }, { adapter });
    assert.equal(r.ok, true, r.why);
    assert.deepEqual(asked, ["groq/openai/gpt-oss", "google/gemini-flash-latest"], "one used before isn't asked");
    assert.match(r.said.join("\n"), /Left out: google\/gemini-flash-latest doesn't work in your OpenCode: Google .*API key is missing/);
    assert.deepEqual(r.order.map((x) => x.model ?? x.id).slice(0, 3), ["groq/openai/gpt-oss", "opus", "deepseek/deepseek-v4-pro"]);
    const saved = readModelOrder(gw);
    assert.deepEqual(saved.order, ["gpt-oss", "claude-opus", "deepseek-v4-pro"]);
    if (gemini) assert.deepEqual(saved.skip, ["gemini-cli"]);
  } finally { await gw.close(); }
  const again = await m.open();
  try { assert.deepEqual(continuationTargets(again, null).slice(0, 3), ["gpt-oss", "claude-opus", "deepseek-v4-pro"], "the terminal's relay takes the same order"); }
  finally { await again.close(); }
});

test("a name that isn't an agent here, an empty list or a broken one changes nothing", async () => {
  const m = await machine();
  const gw = await m.open();
  try {
    const before = readModelOrder(gw);
    for (const [ask, why] of [[{ order: ["claude-opus", "nosuch"] }, /nosuch isn't an agent on this computer/], [{ order: [] }, /at least one/], [{ order: "claude-opus" }, /didn't come through/], [{ order: ["opencode:not a model"] }, /isn't an agent/]]) {
      const r = await saveAgentsOrder(gw, ask);
      assert.equal(r.ok, false); assert.match(r.why, why);
    }
    assert.deepEqual(readModelOrder(gw), before);
  } finally { await gw.close(); }
});

test("the page's addresses: behind the token, and another site can't change the order", async () => {
  const m = await machine();
  const gw = await m.open();
  const token = "agents-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [] });
  const h = { authorization: `Bearer ${token}` };
  try {
    assert.equal((await fetch(s.url + "/agents-order.json")).status, 401);
    const v = await (await fetch(s.url + "/agents-order.json", { headers: h })).json();
    assert.ok(v.order.length && Array.isArray(v.more));
    const claude = v.order.find((r) => r.adapter === "claude").ref;
    const post = (body, headers = h) => fetch(s.url + "/agents-order", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    assert.equal((await post({ order: [claude] }, {})).status, 401);
    assert.equal((await post({ order: [claude] }, { ...h, origin: "https://evil.example" })).status, 403);
    assert.equal((await post({ order: ["nosuch"] })).status, 400);
    const ok = await post({ order: [claude] });
    assert.equal(ok.status, 200);
    assert.deepEqual(readModelOrder(gw).order, [claude]);
    const f = await (await fetch(s.url + "/agents-find.json?q=opus", { headers: h })).json();
    assert.deepEqual(f.found.map((r) => r.ref), [claude]);
  } finally { await s.close(); await gw.close(); }
});
