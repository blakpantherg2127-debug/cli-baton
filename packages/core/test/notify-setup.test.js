// Phone notifications without environment variables (D-267): `notify setup` takes what you paste, sends a
// test message, and keeps it in a file only you can read. Slack, and Apprise when you have it. The same
// message isn't sent twice in a row. Fake servers and a fake fetch only: nothing here reaches a real service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { notifyChannels, sendNotification, readSavedChannels, saveChannel, savedProblem, notifyFile, findApprise } from "../src/notify.js";
import { setupService, chatThatSent, servicesHere, terminalAsker } from "../src/notify-setup.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const SLACK = ["https://hooks.slack.com/services", "T000", "B000", "slack-secret-part"].join("/");
const TOKEN = ["123456", "AAH-telegram-secret-part-abcdef"].join(":");
const envHere = () => ({ CLI_BATON_CONFIG_DIR: join(tmp("notify-setup-"), "config") });

function fakeFetch(answer = () => ({ status: 200 })) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url: String(url), init }); const a = answer(String(url), init); if (a instanceof Error) throw a; return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.json ?? {} }; };
  fn.calls = calls;
  return fn;
}
/** A PATH with an `apprise` command in it (never run: the tests pass their own runner). */
function withApprise() {
  const d = tmp("apprise-bin-");
  writeFileSync(join(d, process.platform === "win32" ? "apprise.exe" : "apprise"), "");
  return { PATH: d };
}

test("saved channels come after the environment; Slack and Apprise are channels too", () => {
  const saved = { slack: SLACK, apprise: { tag: "phone" }, ntfy: "https://ntfy.sh/saved" };
  const r = notifyChannels({ CLI_BATON_NTFY: "https://ntfy.sh/env" }, {}, saved);
  assert.deepEqual(r.channels.map((c) => [c.kind, c.from]), [["ntfy", "environment"], ["slack", "your settings"], ["apprise", "your settings"]]);
  assert.equal(r.channels[0].url, "https://ntfy.sh/env");
  assert.equal(r.channels[2].tag, "phone");
  assert.match(notifyChannels({}, {}, { slack: "https://evil.example/services/x" }).problems[0], /Slack: the webhook must be/);
  assert.deepEqual(notifyChannels({}, {}, {}).channels, [], "nothing is read from anywhere else");
});

test("Slack gets its own format; Apprise is run with the title and body, and its failure is only a warning", async () => {
  const f = fakeFetch();
  const ran = [];
  const run = async (o) => { ran.push(o); return { code: 0 }; };
  const env = withApprise();
  const res = await sendNotification({ project: "shop", status: "done", summary: "All tests pass." }, { env, saved: { slack: SLACK, apprise: {} }, fetch: f, run });
  assert.deepEqual(res.map((x) => x.ok), [true, true]);
  assert.equal(f.calls[0].url, SLACK);
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { text: "*cli-baton · shop: done*\nAll tests pass." });
  assert.equal(ran[0].bin, findApprise(env));
  assert.deepEqual(ran[0].args, ["-t", "cli-baton · shop: done", "-b", "All tests pass."]);
  // A failing Apprise, or one that can't start, is a warning; nothing throws.
  const bad = await sendNotification({ project: "shop", status: "stuck", summary: "x" }, { env, saved: { apprise: { tag: "phone" } }, run: async () => ({ code: 3 }) });
  assert.deepEqual([bad[0].ok, bad[0].error], [false, "apprise ended with exit code 3 (no service has that tag)"]);
  const gone = await sendNotification({ project: "shop", status: "stuck", summary: "y" }, { env, saved: { apprise: {} }, run: async () => { throw new Error("could not start"); } });
  assert.equal(gone[0].ok, false);
  const failing = await sendNotification({ project: "shop", status: "stuck", summary: "z" }, { env: {}, saved: { slack: SLACK }, fetch: fakeFetch(() => ({ status: 500 })) });
  assert.equal(failing[0].ok, false);
  assert.doesNotMatch(failing[0].error, /slack-secret-part/, "the webhook's secret part never shows");
});

test("no repeats: the same message again within half an hour is left out; the test message always goes", async () => {
  const dir = tmp("notify-dedupe-"), f = fakeFetch(), t0 = Date.UTC(2026, 11, 27, 12);
  const m = { project: "shop", status: "done", summary: "All tests pass." };
  const send = (msg, now) => sendNotification(msg, { env: {}, saved: { slack: SLACK }, fetch: f, dedupeDir: dir, now });
  assert.equal((await send(m, t0)).length, 1);
  assert.equal((await send(m, t0 + 60000)).length, 0, "a repeat");
  assert.equal((await send({ ...m, summary: "Something else." }, t0 + 60000)).length, 1, "a different message");
  assert.equal((await send(m, t0 + 31 * 60000)).length, 1, "after half an hour");
  assert.equal((await send({ project: "shop", status: "test" }, t0)).length, 1);
  assert.equal((await send({ project: "shop", status: "test" }, t0)).length, 1);
  assert.equal(f.calls.length, 5);
});

test("setup, Slack: what you paste is checked, tested, saved where only you can read it, and never printed", async () => {
  const env = envHere(), said = [], f = fakeFetch();
  const r = await setupService("slack", { ask: async () => SLACK, say: (t) => said.push(t), env, fetch: f });
  assert.deepEqual(r, { ok: true, saved: true });
  assert.equal(f.calls.length, 1, "one test message");
  assert.equal(readSavedChannels(env).slack, SLACK);
  if (process.platform !== "win32") assert.equal(statSync(notifyFile(env)).mode & 0o077, 0);
  assert.doesNotMatch(said.join("\n"), /slack-secret-part/);
  assert.match(said.join("\n"), /✓ Sent a test message to Slack/);
  // A wrong paste saves nothing.
  const env2 = envHere();
  assert.deepEqual(await setupService("slack", { ask: async () => "https://example.com/hook", say: () => {}, env: env2, fetch: f }), { ok: false, saved: false });
  assert.equal(existsSync(notifyFile(env2)), false);
  // A test that fails: saved only if you say so.
  const env3 = envHere(), fails = fakeFetch(() => ({ status: 404 }));
  assert.equal((await setupService("slack", { ask: async () => SLACK, say: () => {}, env: env3, fetch: fails })).saved, false);
  assert.equal((await setupService("slack", { ask: async () => SLACK, say: () => {}, env: env3, fetch: fails, confirm: async () => true })).saved, true);
});

test("setup, ntfy: Enter makes a topic of your own, shown once so you can subscribe", async () => {
  const env = envHere(), said = [], f = fakeFetch();
  await setupService("ntfy", { ask: async () => "", say: (t) => said.push(t), env, fetch: f });
  const topic = readSavedChannels(env).ntfy;
  assert.match(topic, /^https:\/\/ntfy\.sh\/cli-baton-[a-z0-9]{8,}$/);
  assert.equal(said.join("\n").split(topic).length - 1, 1, "shown once");
  assert.equal(f.calls[0].url, topic);
});

test("setup, Telegram: your chat is the one that sent the bot the number shown here, so no id is typed and nobody else's chat is taken", async () => {
  const env = envHere(), said = [], asked = [];
  const code = () => /\b\d{6}\b/.exec(asked.join("\n"))?.[0];
  const answers = { getMe: { status: 200, json: { ok: true, result: { username: "my_relay_bot" } } }, get getUpdates() { return { status: 200, json: { ok: true, result: [
    { update_id: 1, message: { text: code(), chat: { id: -1001, type: "group", title: "a group" } } },
    { update_id: 2, message: { text: code(), chat: { id: 4242, type: "private", first_name: "Row\u001b[2Jan" } } },
    { update_id: 3, message: { text: "hello bot", chat: { id: 666, type: "private", first_name: "Somebody else" } } }
  ] } }; }, sendMessage: { status: 200, json: { ok: true } } };
  const f = fakeFetch((url) => answers[url.split("/").pop().split("?")[0]]);
  const r = await setupService("telegram", { ask: async (q) => { asked.push(q); return ""; }, askSecret: async () => TOKEN, say: (t) => said.push(t), env, fetch: f });
  assert.equal(r.saved, true);
  assert.deepEqual(readSavedChannels(env).telegram, { token: TOKEN, chat: "4242" });
  assert.match(asked.join("\n"), /send this number to @my_relay_bot/i);
  assert.match(said.join("\n"), /Only this chat will get messages/);
  assert.doesNotMatch(said.join("\n"), /\u001b/, "a name can't send codes to the terminal");
  // Telegram remembers the last filter asked for, and the watcher asks for button presses only (D-268):
  // messages are asked for by name, and once before you are told to send one.
  const polls = f.calls.filter((c) => c.url.includes("getUpdates"));
  assert.ok(polls.length >= 2);
  for (const p of polls) assert.match(decodeURIComponent(p.url), /allowed_updates=\["message"\]/);
  assert.doesNotMatch(said.join("\n"), /telegram-secret-part/);
  assert.equal(JSON.parse(f.calls.at(-1).init.body).chat_id, "4242");
  // A token Telegram doesn't know: said plainly, nothing saved, no token in the words.
  const env2 = envHere(), said2 = [];
  const r2 = await setupService("telegram", { ask: async () => "", askSecret: async () => TOKEN, say: (t) => said2.push(t), env: env2, fetch: fakeFetch(() => ({ status: 401 })) });
  assert.equal(r2.saved, false);
  assert.match(said2.join("\n"), /doesn't know that token/);
  assert.doesNotMatch(said2.join("\n"), /telegram-secret-part/);
  assert.equal(await chatThatSent("123456", {}, fakeFetch(() => ({ status: 200, json: { ok: true, result: [{ message: { text: "1234567", chat: { id: 5, type: "private" } } }] } })), TOKEN), null);
});

test("setup, Apprise: offered only when the apprise command is installed; keeps no address or key", async () => {
  assert.ok(!servicesHere({ PATH: tmp("empty-path-") }).some((s) => s.kind === "apprise"));
  const pathEnv = withApprise();
  assert.ok(servicesHere(pathEnv).some((s) => s.kind === "apprise"));
  const env = { ...envHere(), ...pathEnv };
  const r = await setupService("apprise", { ask: async () => "phone", say: () => {}, env, run: async () => ({ code: 0 }) });
  assert.equal(r.saved, true);
  assert.deepEqual(readSavedChannels(env).apprise, { tag: "phone" });
  saveChannel("apprise", null, env);
  assert.deepEqual(readSavedChannels(env), {});
});

test("what you paste never shows on the terminal, also when it is longer than the line", async () => {
  let screen = "";
  const input = new PassThrough(), output = new Writable({ write(c, e, cb) { screen += c; cb(); } });
  Object.assign(output, { columns: 40, isTTY: true });
  const t = await terminalAsker({ input, output });
  const secret = `https://hooks.slack.com/services/${"SECRET".repeat(30)}`;
  setTimeout(() => { input.write(secret); input.write("\r"); }, 20);
  assert.equal(await t.askSecret("Paste it: "), secret);
  assert.match(screen, /^\(what you paste won.t show\) Paste it: /, "said, or it looks as if the paste failed (D-283)");
  assert.doesNotMatch(screen, /SECRET|hooks/);
  setTimeout(() => input.write("2\r"), 20);
  assert.equal(await t.ask("Number: "), "2");
  assert.match(screen, /Number: .*2/s, "an ordinary answer shows as you type it");
  t.close();
});

test("a damaged notify.json is said and kept, not overwritten", async () => {
  const env = envHere();
  saveChannel("slack", SLACK, env);
  const broken = readFileSync(notifyFile(env), "utf8").slice(0, -4);
  writeFileSync(notifyFile(env), broken);
  assert.match(savedProblem(env), /notify\.json can't be read/);
  assert.doesNotMatch(savedProblem(env), /slack-secret-part/);
  saveChannel("ntfy", "https://ntfy.sh/new", env);
  assert.equal(savedProblem(env), null);
  assert.equal(readFileSync(`${notifyFile(env)}.unreadable`, "utf8"), broken);
});

test("cli: notify setup telegram, piped, against a stand-in Telegram; the token never shows; notify lists it", { timeout: 60000 }, async () => {
  const got = [];
  let seen = "";
  const code = async () => { for (let i = 0; i < 250; i++) { const m = /\b\d{6}\b/.exec(seen); if (m) return m[0]; await new Promise((r) => setTimeout(r, 20)); } return "none"; };
  const server = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", async () => {
      got.push({ url: req.url, body: b });
      const m = req.url.split("/").pop().split("?")[0];
      const result = m === "getMe" ? { username: "stand_in_bot" } : m === "getUpdates" ? got.filter((g) => g.url.includes("getUpdates")).length === 1 ? [] : [{ update_id: 9, message: { text: await code(), chat: { id: 77, type: "private", first_name: "Me" } } }] : true;
      res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true, result }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const home = tmp("notify-cli-home-");
    const env = { ...process.env, NODE_TEST_CONTEXT: "", CLI_BATON_CONFIG_DIR: join(home, "config"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_TELEGRAM_API: `http://127.0.0.1:${server.address().port}`, CLI_BATON_NO_TIP: "1" };
    for (const k of ["CLI_BATON_NTFY", "CLI_BATON_TELEGRAM_TOKEN", "CLI_BATON_TELEGRAM_CHAT", "CLI_BATON_DISCORD_WEBHOOK", "CLI_BATON_SLACK_WEBHOOK"]) delete env[k];
    const run = (args, input) => new Promise((resolve) => {
      const c = spawn(process.execPath, [CLI, ...args], { cwd: home, env });
      let out = ""; c.stdout.on("data", (d) => { out += d; seen += d; }); c.stderr.on("data", (d) => (out += d));
      c.on("close", (code) => resolve({ code, out }));
      c.stdin.end(input);
    });
    const r = await run(["notify", "setup", "telegram"], `${TOKEN}\n\n`);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /✓ Sent a test message to Telegram/);
    assert.doesNotMatch(r.out, /telegram-secret-part/);
    assert.equal(JSON.parse(readFileSync(join(home, "config", "notify.json"), "utf8")).telegram.chat, "77");
    assert.ok(got.some((g) => g.url.endsWith("/sendMessage") && JSON.parse(g.body).chat_id === "77"));
    const list = await run(["notify"], "");
    assert.match(list.out, /Phone notifications go to: Telegram \(your settings\)/);
    assert.doesNotMatch(list.out, /telegram-secret-part/);
    const rm = await run(["notify", "remove", "telegram"], "");
    assert.equal(rm.code, 0, rm.out);
    assert.match((await run(["notify"], "")).out, /No phone notifications are set up/);
  } finally { server.close(); }
});

test("the relay's phone step: what notify setup saved, by notify-on, and a failure comes back as a result, never an error", async () => {
  // bin/cli-baton.js fills the relay's notifyPhone this way; test/notify.test.js runs a relay through a failing one.
  const { allowedNow } = await import("../src/notify.js");
  const env = envHere(), f = fakeFetch(() => new Error("network down")), dir = tmp("notify-relay-dedupe-");
  saveChannel("slack", SLACK, env);
  const notifyPhone = async (m) => (allowedNow(m.status, { notifyOn: new Set(["done"]) }) ? sendNotification(m, { env: {}, saved: readSavedChannels(env), dedupeDir: dir, fetch: f }) : []);
  const done = await notifyPhone({ project: "p", status: "done", summary: "ok" });
  assert.deepEqual([done[0].channel, done[0].ok], ["Slack", false]);
  assert.deepEqual(await notifyPhone({ project: "p", status: "waiting", summary: "x" }), [], "not in notify-on");
});
