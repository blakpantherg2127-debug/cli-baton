// `cli-baton models`: picking who does the work by number or by part of a name (D-229).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { createFakeCli } from "../src/testing/index.js";
import { choices, find, idFor, keepAnswering, listText, pick, save, warnings } from "../src/pick-models.js";
import { continuationTargets } from "../src/continue.js";
import { readModelOrder } from "../src/model-order.js";
import { openCodeDbPath, openCodeModelsUsed } from "../src/opencode-db.js";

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

test("OpenCode runs the model you last used there: not one that failed, nor one cli-baton chose", async () => {
  const m = await machine();
  assert.deepEqual((await openCodeModelsUsed(m.env)).map((u) => u.model), ["deepseek/deepseek-v4-pro", "opencode/big-pickle"]);
  const gw = await m.open();
  assert.equal(gw.config.targets.opencode.model, "deepseek/deepseek-v4-pro");
  await gw.close();
  assert.deepEqual(await openCodeModelsUsed({ XDG_DATA_HOME: join(m.root, "none") }), []);
});

test("the list: who works now, what you can add, and nothing twice", async () => {
  const m = await machine();
  const gw = await m.open();
  const c = await choices(gw);
  assert.equal(c.order[0].id, "claude-opus");
  assert.ok(!c.order.some((e) => e.adapter === "opencode"), "OpenCode isn't used until you add it");
  assert.deepEqual(c.more.map((e) => e.model), ["deepseek/deepseek-v4-pro", "opencode/big-pickle"]);
  assert.match(listText(c), /^Who does the work, first to last:\n +1 {2}Claude Code +opus/);
  assert.match(listText(c), /Not used unless you add them:\n +\d+ {2}OpenCode +deepseek\/deepseek-v4-pro/);
  await gw.close();
});

test("numbers and names pick the order; two OpenCode models are two agents, and both are used", async () => {
  const m = await machine();
  const gw = await m.open();
  const c = await choices(gw);
  const at = (model) => String([...c.order, ...c.more].findIndex((e) => e.model === model) + 1);
  const said = [];
  const answers = [`1 ${at("deepseek/deepseek-v4-pro")}, pickle`];
  const picked = await pick(gw, { ask: async () => answers.shift(), say: (t) => said.push(t), models: async () => ALL });
  assert.deepEqual(save(gw, picked), ["claude-opus", "deepseek-v4-pro", "big-pickle"]);
  await gw.close();
  const again = await m.open();
  assert.deepEqual(continuationTargets(again, null).slice(0, 3), ["claude-opus", "deepseek-v4-pro", "big-pickle"]);
  assert.equal(again.config.targets["big-pickle"].model, "opencode/big-pickle");
  // Picking again keeps the names, and one taken out of the order is no longer an agent.
  const c2 = await choices(again);
  save(again, [c2.order.find((e) => e.id === "big-pickle"), c2.order.find((e) => e.id === "gemini-cli")]);
  assert.deepEqual(readModelOrder(again), { order: ["big-pickle", "gemini-cli"], skip: [], opencode: { "big-pickle": "opencode/big-pickle" } });
  await again.close();
});

test("an unclear answer is asked again; Enter keeps things as they are", async () => {
  const m = await machine();
  const gw = await m.open();
  const said = [];
  const answers = ["99", "nothing-like-it", "deepseek 1", "gpt-oss"];
  const picked = await pick(gw, { ask: async () => answers.shift(), say: (t) => said.push(t), models: async () => ALL.filter((x) => x !== "deepseek/deepseek-flash") });
  assert.match(said.join("\n"), /There is no 99 in the list\./);
  assert.match(said.join("\n"), /Nothing called "nothing-like-it" here or in OpenCode\./);
  assert.deepEqual(picked.map((e) => e.model), ["deepseek/deepseek-v4-pro", "opus"]);
  assert.equal(await pick(gw, { ask: async () => " ", say: () => {} }), null);
  const many = [];
  const next = ["google flash", ""];
  await pick(gw, { ask: async () => next.shift(), say: (t) => many.push(t), models: async () => ["a/x-flash", "b/y-flash"] });
  assert.match(many.join("\n"), /"flash" can be:\n +\d+ {2}OpenCode \(a\/x-flash\)\n +\d+ {2}OpenCode \(b\/y-flash\)/);
  await gw.close();
});

test("a model you never used is asked one question first, and left out with the reason if it fails", async () => {
  const m = await machine();
  const gw = await m.open();
  const said = [], asked = [];
  const adapter = { invoke: async (req) => { asked.push(req.target.model); if (/google/.test(req.target.model)) throw new Error("opencode: Google Generative AI API key is missing. (not signed in)"); return { text: "ready" }; } };
  const e = (model) => ({ id: null, adapter: "opencode", model });
  const kept = await keepAnswering(gw, [{ id: "codex", adapter: "codex" }, e("deepseek/deepseek-v4-pro"), e("google/gemini-flash-latest"), e("groq/openai/gpt-oss")], { say: (t) => said.push(t), adapter });
  assert.deepEqual(kept.map((x) => x.id ?? x.model), ["codex", "deepseek/deepseek-v4-pro", "groq/openai/gpt-oss"]);
  assert.deepEqual(asked, ["google/gemini-flash-latest", "groq/openai/gpt-oss"], "one you have used isn't asked");
  assert.match(said.join("\n"), /Left out: google\/gemini-flash-latest doesn't work in your OpenCode: Google .*API key is missing.*\n.*opencode auth login/);
  await gw.close();
});

test("names and warnings", async () => {
  assert.equal(idFor("deepseek/deepseek-v4-pro", new Set()), "deepseek-v4-pro");
  assert.equal(idFor("openrouter/codex", new Set(["codex"])), "openrouter-codex");
  assert.match(warnings([{ adapter: "opencode", model: "deepseek/deepseek-v4-pro" }]).join(), /can cost money/);
  assert.deepEqual(warnings([{ adapter: "opencode", model: "opencode/big-pickle" }, { adapter: "codex" }]), []);
  assert.match(warnings([{ adapter: "pi" }]).join(), /never asks/);
  const list = [{ id: "claude-opus", adapter: "claude", model: "opus" }, { id: "claude-sonnet", adapter: "claude", model: "sonnet" }];
  assert.deepEqual((await find(null, "opus", list)).map((e) => e.id), ["claude-opus"]);
  assert.equal((await find(null, "claude", list)).length, 2);
});

test("the command: --order takes part of a name, says what it means, and refuses a name it can't place", async () => {
  const m = await machine();
  const bin = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
  const run = (...a) => spawnSync(process.execPath, ["--no-warnings", bin, "models", ...a], { cwd: join(m.root, "work"), env: { ...m.env, FAKE_CLI_KIND: "opencode" }, encoding: "utf8" });
  const ok = run("--order", "gemini-cli,opus,deepseek-v4");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Saved\. Work goes to: Gemini CLI → Claude Code \(opus\) → OpenCode \(deepseek\/deepseek-v4-pro\)/);
  assert.match(ok.stdout, /can cost money, also while you're away/);
  assert.deepEqual(JSON.parse(readFileSync(join(m.env.CLI_BATON_STATE_DIR, "model-order.json"), "utf8")).opencode, { "deepseek-v4-pro": "deepseek/deepseek-v4-pro" });
  const bad = run("--order", "opus,nosuch");
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /Not an agent here: nosuch/);
  assert.match(run().stdout, /2 {2}Claude Code +opus/, "a refused order changes nothing");
  assert.match(run("--reset").stdout, /order is cleared/);
  assert.match(run().stdout, /Not used unless you add them/);
});
