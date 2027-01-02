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
import { readModelOrder, writeModelOrder } from "../src/model-order.js";
import { openCodeDbPath } from "../src/opencode-db.js";
import { serveDashboard } from "../src/dashboard.js";

const ALL = ["deepseek/deepseek-v4-pro", "deepseek/deepseek-flash", "opencode/big-pickle", "google/gemini-flash-latest", "groq/openai/gpt-oss"];

/** A machine with fake Claude Code, Gemini CLI and OpenCode, and an OpenCode history of two models. */
async function machine(alsoUsed = []) {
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
  for (const model of alsoUsed) said("mine", model);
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
    // OpenCode isn't used until it is added: each model used lately is offered, with what it costs.
    const oc = v.more.filter((r) => r.adapter === "opencode");
    assert.deepEqual(oc.map((r) => r.model), ["deepseek/deepseek-v4-pro", "opencode/big-pickle"]);
    for (const r of oc) { assert.equal(r.doesLine, "Not used yet"); assert.equal(r.ref, `opencode:${r.model}`); }
    assert.match(oc[0].warning, /your own account in OpenCode: it can cost money/);
    assert.equal(oc[1].warning, null, "OpenCode's own free model costs nothing");
    const gemini = [...v.order, ...v.more, ...v.checkOnly].find((r) => r.adapter === "gemini-cli");
    for (const r of [claude, ...oc, gemini]) assert.equal(r.limitLine, null, "the limit of every agent here is noticed");
    for (const r of [...v.order, ...v.more, ...v.checkOnly]) assert.doesNotMatch(`${r.doesLine} ${r.limitLine}`, /\bReady\b/);
  } finally { await gw.close(); }
});

test("an agent at its limit keeps its place, and its row says until when: a press on another one moves only that one", async () => {
  const m = await machine();
  const gw = await m.open();
  try {
    const before = (await agentsOrder(gw)).order.map((r) => r.ref), rest = before[0], until = Date.now() + 3600000;
    gw.state.setCooldown([rest], { until, cls: "quota", code: "QUOTA_LIMIT", reason: "at its limit" });
    for (const saved of [false, true]) {
      const v = await agentsOrder(gw);
      assert.deepEqual([v.yours, v.order.map((r) => r.ref)], [saved, before]);
      assert.deepEqual([v.order[0].limit, v.order[1].limit], [{ until }, null], "which one ran out");
      const moved = [...before.slice(0, -2), before.at(-1), before.at(-2)];
      assert.equal((await saveAgentsOrder(gw, { order: saved ? before : moved, stamp: v.stamp })).ok, true);
      assert.equal(readModelOrder(gw).order[0], rest);
      if (!saved) assert.equal((await saveAgentsOrder(gw, { order: before, stamp: (await agentsOrder(gw)).stamp })).ok, true);
    }
    // One that couldn't be reached rests a few minutes: no limit.
    gw.state.clearCooldown(); gw.state.setCooldown([rest], { until: Date.now() + 300000, cls: "transient", code: "BACKEND_UNAVAILABLE", reason: "503" });
    const now = (await agentsOrder(gw)).order[0];
    assert.deepEqual([now.ref, now.limit], [rest, null]);
    assert.doesNotMatch(now.note ?? "", /limit/);
  } finally { await gw.close(); }
});

test("an agent that can't be found just now keeps its place and its OpenCode name when another one is moved", async () => {
  const m = await machine();
  const gw = await createGateway({ env: m.env, cwd: join(m.root, "work"), detect: { adapters: ["claude"] } });
  try {
    const ids = (await agentsOrder(gw)).order.map((r) => r.id);
    assert.ok(ids.length >= 2, ids.join(", "));
    writeModelOrder(gw, { order: ["codex", ids[0], "v4", ...ids.slice(1)], skip: ["pi"], opencode: { v4: "deepseek/deepseek-v4-pro" } });
    const v = await agentsOrder(gw), moved = [v.order[1].ref, v.order[0].ref, ...v.order.slice(2).map((r) => r.ref)];
    assert.equal((await saveAgentsOrder(gw, { order: moved, stamp: v.stamp })).ok, true);
    const now = readModelOrder(gw);
    assert.deepEqual(now.order, ["codex", ids[1], ids[0], "v4", ...ids.slice(2)], "first stays first, and the other one after the agent it came after");
    assert.deepEqual([now.skip, now.opencode], [["pi"], { v4: "deepseek/deepseek-v4-pro" }]);
  } finally { await gw.close(); }
});

test("looking at the page takes away no OpenCode agent of your own config", async () => {
  const m = await machine();
  const gw = await createGateway({ env: m.env, cwd: join(m.root, "work"), detect: false, config: { targets: { claude: { adapter: "claude", bin: m.env.CLAUDE_BIN }, opencode: { adapter: "opencode", bin: m.env.OPENCODE_BIN }, "my-oc": { adapter: "opencode", bin: m.env.OPENCODE_BIN, model: "corp/coder" } } } });
  try {
    writeModelOrder(gw, { order: ["my-oc", "claude"] });
    const v = await agentsOrder(gw);
    assert.deepEqual(v.order.map((r) => r.ref).slice(0, 2), ["my-oc", "claude"]);
    assert.equal(gw.config.targets["my-oc"].model, "corp/coder");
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

test("the running app and the file always agree: a model taken out and added again, and one added in the terminal meanwhile", async () => {
  const m = await machine();
  const app = await m.open();
  const adapter = { invoke: async () => ({ text: "ready" }) };
  try {
    const claude = (await agentsOrder(app)).order.find((r) => r.adapter === "claude").ref;
    assert.equal((await saveAgentsOrder(app, { order: [claude, "opencode:opencode/big-pickle"] }, { adapter })).ok, true);
    assert.equal((await saveAgentsOrder(app, { order: [claude] }, { adapter })).ok, true, "taken out");
    const back = await saveAgentsOrder(app, { order: [claude, "opencode:opencode/big-pickle"] }, { adapter });
    assert.equal(back.ok, true, back.why);
    assert.deepEqual(readModelOrder(app).opencode, { "big-pickle": "opencode/big-pickle" }, "added again, it keeps its OpenCode name");
    // Meanwhile, in the terminal: `cli-baton models` adds another one.
    const term = await m.open();
    try { const { save } = await import("../src/pick-models.js"); const c = await (await import("../src/pick-models.js")).choices(term); save(term, [...c.order.filter((e) => e.id === "big-pickle" || e.adapter === "claude"), { id: null, adapter: "opencode", model: "deepseek/deepseek-v4-pro" }]); }
    finally { await term.close(); }
    const v = await agentsOrder(app);
    assert.ok(v.order.some((r) => r.model === "deepseek/deepseek-v4-pro"), "the running app lists it");
    assert.equal((await saveAgentsOrder(app, { order: v.order.map((r) => r.ref), stamp: v.stamp }, { adapter })).ok, true);
    assert.ok(readModelOrder(app).order.includes("deepseek-v4-pro"), "and its next save keeps it");
  } finally { await app.close(); }
  const fresh = await m.open();
  try { assert.deepEqual(continuationTargets(fresh, null).filter((id) => ["big-pickle", "deepseek-v4-pro"].includes(id)).sort(), ["big-pickle", "deepseek-v4-pro"], "a relay uses both"); }
  finally { await fresh.close(); }
});

test("only OpenCode's suggestions are cut: with 13 models used, every agent is still listed, and one left out stays out", async () => {
  const many = Array.from({ length: 13 }, (_, i) => `zz/model-${i}`);
  const m = await machine(many);
  const gw = await m.open();
  try {
    const v = await agentsOrder(gw);
    assert.equal(v.more.filter((r) => r.adapter === "opencode").length, 12);
    const gemini = [...v.order, ...v.more].find((r) => r.adapter === "gemini-cli");
    assert.ok(gemini, "Gemini CLI is still listed");
    const claude = v.order.find((r) => r.adapter === "claude").ref;
    assert.equal((await saveAgentsOrder(gw, { order: [claude], skip: [gemini.ref] })).ok, true);
    // Saved again without naming it: it stays left out.
    assert.equal((await saveAgentsOrder(gw, { order: [claude] })).ok, true);
    assert.deepEqual(readModelOrder(gw).skip, ["gemini-cli"]);
  } finally { await gw.close(); }
});

test("one save at a time, none over a newer order, doubles dropped, at most three new models, asked at the same time", async () => {
  const m = await machine();
  const gw = await m.open();
  let open = 0, most = 0;
  const slow = { invoke: async () => { open++; most = Math.max(most, open); await new Promise((r) => setTimeout(r, 100)); open--; return { text: "ready" }; } };
  try {
    const v = await agentsOrder(gw);
    const claude = v.order.find((r) => r.adapter === "claude").ref;
    const first = saveAgentsOrder(gw, { order: [claude, "opencode:a/one", "opencode:b/two", "opencode:a/one"], stamp: v.stamp }, { adapter: slow });
    const second = await saveAgentsOrder(gw, { order: [claude], stamp: v.stamp }, { adapter: slow });
    assert.match(second.why, /Another change to this list is being saved/);
    const r = await first;
    assert.equal(r.ok, true, r.why);
    assert.equal(most, 2, "the two new ones were asked at the same time, the double once");
    assert.deepEqual(readModelOrder(gw).order, ["claude-opus", "one", "two"]);
    const stale = await saveAgentsOrder(gw, { order: [claude], stamp: v.stamp });
    assert.equal(stale.ok, false); assert.equal(stale.changed, true);
    assert.deepEqual(readModelOrder(gw).order, ["claude-opus", "one", "two"], "an order saved meanwhile wins");
    const four = await saveAgentsOrder(gw, { order: [claude, "opencode:c/1", "opencode:c/2", "opencode:c/3", "opencode:c/4"] }, { adapter: slow });
    assert.match(four.why, /at most 3 new OpenCode models/);
    assert.match((await findAgents(gw, "x/new-one", { models: async () => ["x/new-one"] }))[0].asks, /one short question first, on your account/);
  } finally { await gw.close(); }
});

test("the same model from two providers is two agents, each with its provider; OpenCode Zen's paid models say they cost money", async () => {
  const m = await machine();
  const gw = await m.open();
  try {
    const claude = (await agentsOrder(gw)).order.find((r) => r.adapter === "claude").ref;
    const r = await saveAgentsOrder(gw, { order: [claude, "opencode:groq/gpt-oss", "opencode:openrouter/gpt-oss"] }, { adapter: { invoke: async () => ({ text: "ready" }) } });
    assert.equal(r.ok, true, r.why);
    const oc = r.order.filter((x) => x.adapter === "opencode");
    assert.deepEqual(oc.map((x) => x.model), ["groq/gpt-oss", "openrouter/gpt-oss"]);
    assert.equal(new Set(oc.map((x) => x.id)).size, 2);
    assert.deepEqual(oc.map((x) => x.name), ["OpenCode (groq/gpt-oss)", "OpenCode (openrouter/gpt-oss)"]);
    const found = await findAgents(gw, "zen", { models: async () => ["opencode/zen-paid", "opencode/big-pickle"] });
    assert.match(found.find((x) => x.model === "opencode/zen-paid").warning, /can cost money/);
  } finally { await gw.close(); }
});

test("refused: an agent that only checks work, no model answering, and a write that fails leaves the old file", async () => {
  const m = await machine();
  const gw = await m.open();
  try {
    gw.config.targets["gemini-flash"] = { id: "gemini-flash", adapter: "gemini-api", model: "gemini-flash-latest", provider: "google", tier: "fast" };
    const v = await agentsOrder(gw);
    const check = v.checkOnly.find((r) => r.adapter === "gemini-api");
    assert.ok(check, "an API key only checks work");
    assert.equal(check.name, "Gemini (API key) (gemini-flash-latest)");
    assert.equal(check.limitLine, null);
    assert.match((await saveAgentsOrder(gw, { order: [check.ref] })).why, /only checks finished work/);
    const none = await saveAgentsOrder(gw, { order: ["opencode:no/one"] }, { adapter: { invoke: async () => { throw new Error("opencode: no key"); } } });
    assert.match(none.why, /None of them answered/);
    assert.match(none.said.join("\n"), /no\/one doesn't work in your OpenCode: no key/);
    const claude = v.order.find((r) => r.adapter === "claude").ref;
    assert.equal((await saveAgentsOrder(gw, { order: [claude] })).ok, true);
    const file = join(m.env.CLI_BATON_STATE_DIR, "model-order.json"), before = readFileSync(file, "utf8");
    const { chmodSync } = await import("node:fs");
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      chmodSync(m.env.CLI_BATON_STATE_DIR, 0o500);
      try {
        const failed = await saveAgentsOrder(gw, { order: [claude, v.order.find((r) => r.adapter === "gemini-cli")?.ref ?? claude] });
        assert.equal(failed.ok, false); assert.match(failed.why, /couldn't be saved/);
      } finally { chmodSync(m.env.CLI_BATON_STATE_DIR, 0o700); }
      assert.equal(readFileSync(file, "utf8"), before, "the old order is still there, whole");
    }
  } finally { await gw.close(); }
});

test("\"Check again\" looks again: an agent installed while the app runs is found, and can be given work", { skip: process.platform === "win32" && "the stand-in agent is copied under a name of its own" }, async () => {
  const fake = createFakeCli();
  const root = mkdtempSync(join(tmpdir(), "again-"));
  const later = join(root, "gemini-later");
  const env = { ...process.env, ...fake.env, XDG_DATA_HOME: join(root, "data"), CLI_BATON_STATE_DIR: join(root, "state"), CLI_BATON_NO_TIP: "1", CLAUDE_BIN: fake.bin, GEMINI_CLI_BIN: later, USERPROFILE: root, HOME: root };
  mkdirSync(join(root, "work"));
  const gw = await createGateway({ env, cwd: join(root, "work"), detect: { adapters: ["claude", "gemini-cli"] } });
  const token = "again-token-0123456789abcdef";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [] });
  const setup = async () => (await (await fetch(s.url + "/setup.json", { headers: { authorization: `Bearer ${token}` } })).json()).agents.find((a) => a.adapter === "gemini-cli");
  try {
    assert.equal((await setup())?.found ?? false, false);
    const { copyFileSync, chmodSync } = await import("node:fs");
    copyFileSync(fake.bin, later); chmodSync(later, 0o755);
    assert.equal((await setup())?.found ?? false, false, "not more often than every few seconds");
    gw.lookedForAgentsAt = Date.now() - 6000;
    assert.equal((await setup()).found, true, "found after it was installed");
    assert.ok(gw.config.targets["gemini-cli"], "and it can be given work");
  } finally { await s.close(); await gw.close(); }
});
