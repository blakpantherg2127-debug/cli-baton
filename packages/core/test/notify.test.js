// Phone notifications (D-160): ntfy, Telegram and Discord, set by environment variable or the
// config file. Every test uses a fake fetch: nothing here touches the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { notifyChannels, notifyMessage, summaryLine, sendNotification, channelName } from "../src/notify.js";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const TOKEN = "123456:ABC-secret_token";
const HOOK = "https://discord.com/api/webhooks/42/hook-secret";
const ALL = { CLI_BATON_NTFY: "https://ntfy.sh/my-relays", CLI_BATON_TELEGRAM_TOKEN: TOKEN, CLI_BATON_TELEGRAM_CHAT: "-100777", CLI_BATON_DISCORD_WEBHOOK: HOOK };

/** A fake fetch that records each call and answers with `status`. */
function fakeFetch(status = () => 200) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url: String(url), init }); const s = status(String(url)); if (s instanceof Error) throw s; return { ok: s >= 200 && s < 300, status: s }; };
  fn.calls = calls;
  return fn;
}

test("channels come from the environment or the config file, never with a broken value", () => {
  assert.deepEqual(notifyChannels({}, {}).channels, []);
  const all = notifyChannels(ALL, {});
  assert.deepEqual(all.channels.map((c) => c.kind), ["ntfy", "telegram", "discord"]);
  assert.deepEqual(all.problems, []);
  const fromFile = notifyChannels({}, { ntfy: "https://ntfy.example.org/t", telegram: { token: TOKEN, chat: 5 }, discord: HOOK });
  assert.deepEqual(fromFile.channels.map((c) => c.kind), ["ntfy", "telegram", "discord"]);
  assert.equal(fromFile.channels[1].chat, "5");
  assert.equal(notifyChannels({ CLI_BATON_NTFY: "https://ntfy.sh/env" }, { ntfy: "https://ntfy.sh/file" }).channels[0].url, "https://ntfy.sh/env", "the environment wins");
  const bad = notifyChannels({ CLI_BATON_NTFY: "my-topic", CLI_BATON_TELEGRAM_TOKEN: TOKEN, CLI_BATON_DISCORD_WEBHOOK: "https://evil.example/api/webhooks/1/x" }, {});
  assert.deepEqual(bad.channels, []);
  assert.equal(bad.problems.length, 3);
  assert.match(bad.problems.join("\n"), /CLI_BATON_TELEGRAM_CHAT/);
  assert.doesNotMatch(bad.problems.join("\n"), /secret/, "a problem never repeats a token");
  assert.equal(channelName({ kind: "ntfy", url: "https://ntfy.sh/my-relays" }), "ntfy (ntfy.sh)");
});

test("a message holds the folder, the status, one line and the PR link, and never code or the goal", () => {
  const summary = "Done in 4 turns across 2 agents: `npm test` passes on commit abc1234.\n\nReview before you merge:\n- It adds a dependency: left-pad.\n\nWhat was asked:\n  ✓ R1 Add rotate(n) to FixedDeque: src/deque.js:12 `rotate(n) {`";
  const m = notifyMessage({ project: "widget", status: "done", summary, pr: "https://github.com/acme/widget/pull/7" });
  assert.equal(m.title, "cli-baton · widget: done");
  assert.equal(m.body, "Done in 4 turns across 2 agents: the check passes on commit abc1234.\nhttps://github.com/acme/widget/pull/7");
  assert.doesNotMatch(m.body, /npm test|rotate|left-pad|src\//);
  assert.equal(summaryLine("x".repeat(300)).length, 158);
  assert.equal(notifyMessage({ project: "p", status: "waiting", summary: "" }).title, "cli-baton · p: waiting for a usage reset");
  assert.equal(notifyMessage({ project: "p", status: "stuck", summary: "No progress.", pr: "javascript:alert(1)" }).body, "No progress.", "only an https link goes");
});

test("sendNotification posts to each channel in its own format, with a fake fetch", async () => {
  const f = fakeFetch();
  const r = await sendNotification({ project: "widget", status: "stuck", summary: "No progress in 4 turns. Work so far is on baton/relay-1.", pr: null }, { env: ALL, fetch: f });
  assert.deepEqual(r.map((x) => [x.channel, x.ok]), [["ntfy (ntfy.sh)", true], ["Telegram", true], ["Discord", true]]);
  const [ntfy, tg, dc] = f.calls;
  assert.equal(ntfy.url, "https://ntfy.sh/my-relays");
  assert.equal(ntfy.init.body, "No progress in 4 turns.");
  assert.equal(ntfy.init.headers.Title, "cli-baton - widget: couldn't be finished", "a header carries plain ASCII only");
  assert.equal(tg.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.deepEqual(JSON.parse(tg.init.body), { chat_id: "-100777", text: "cli-baton · widget: couldn't be finished\nNo progress in 4 turns.", disable_web_page_preview: true });
  assert.equal(dc.url, HOOK);
  assert.deepEqual(JSON.parse(dc.init.body), { content: "**cli-baton · widget: couldn't be finished**\nNo progress in 4 turns.", allowed_mentions: { parse: [] } });
});

test("a failed notification is a warning with no token in it, and the others still go", async () => {
  const f = fakeFetch((url) => (url.includes("telegram") ? new Error(`connect ECONNREFUSED ${url}`) : url.includes("discord") ? 404 : 200));
  const r = await sendNotification({ project: "w", status: "done", summary: "Done." }, { env: ALL, fetch: f });
  assert.deepEqual(r.map((x) => x.ok), [true, false, false]);
  assert.equal(r[2].error, "HTTP 404");
  assert.doesNotMatch(JSON.stringify(r), /ABC-secret_token|hook-secret/);
  assert.match(r[1].error, /bot<token>|<token>/);
});

function repo() {
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const dir = mkdtempSync(join(tmpdir(), "notify-relay-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nconsole.log('# pass ' + Math.min(n, 2) + '\\n# fail ' + Math.max(0, 2 - n)); if (n < 2) process.exit(1);\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "init");
  return dir;
}
const stepper = (id, mode = "solve") => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
  async invoke(req) { if (mode === "solve") { const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}step\n`); } else writeFileSync(join(req.cwd, "n.md"), "same\n"); return { text: "ok" }; } });

test("relay: done and stuck send a phone notification with the folder's name, and a failed one is only a warning", async () => {
  for (const [mode, status] of [["solve", "done"], ["spin", "stuck"]]) {
    const dir = repo(), sent = [], info = [];
    const gw = await createGateway({ adapters: [stepper("aa", mode)], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
    try {
      const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: (s) => info.push(s), cwd: dir, goal: "Write two steps. SECRET-GOAL-WORDS", verify: "node check.js", on: ["aa"], sleep: async () => assert.fail("no wait"),
        notifyPhone: async (m) => { sent.push(m); return [{ channel: "Telegram", ok: false, error: "HTTP 500" }]; } });
      assert.equal(r.status, status);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].status, status);
      assert.equal(sent[0].project, dir.split(/[\\/]/).at(-1));
      assert.doesNotMatch(JSON.stringify(sent[0]), /SECRET-GOAL-WORDS/);
      assert.ok(info.some((s) => s.includes("warning: the Telegram notification failed (HTTP 500); the relay goes on")));
      assert.equal(readRelay(gw).status, status, "the relay's result doesn't change");
    } finally { await gw.close(); }
  }
});

test("relay: waiting for a usage reset sends a phone notification", async () => {
  const dir = repo(), sent = [];
  const gw = await createGateway({ adapters: [stepper("aa")], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
  gw.recordQuota(gw.config.targets.aa, { source: "test", at: Date.now(), allowed: false, windows: [{ name: "five_hour", usedPercent: 100, resetsAt: Date.now() + 3600000 }] });
  try {
    const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Write two steps.", verify: "node check.js", on: ["aa"], yieldOnWait: true, notifyPhone: async (m) => { sent.push(m); return []; } });
    assert.equal(r.status, "waiting");
    assert.deepEqual(sent.map((m) => m.status), ["waiting"]);
    assert.match(sent[0].summary, /usage limit/);
  } finally { await gw.close(); }
});

test("cli: notify --test with nothing set up, or a bad value, says how and sends nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "notify-cli-"));
  const env = { ...process.env, NODE_TEST_CONTEXT: "" };
  for (const k of Object.keys(env)) if (k.startsWith("CLI_BATON_")) delete env[k];
  const none = spawnSync(process.execPath, [CLI, "notify", "--test"], { cwd: dir, encoding: "utf8", env });
  assert.equal(none.status, 1);
  assert.match(none.stdout, /No phone notifications are set up/);
  assert.match(none.stdout, /CLI_BATON_NTFY=/);
  // A bad value is reported without sending anything (no network in tests: only problems here).
  const bad = spawnSync(process.execPath, [CLI, "notify", "--test"], { cwd: dir, encoding: "utf8", env: { ...env, CLI_BATON_DISCORD_WEBHOOK: "not a url" } });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Discord: CLI_BATON_DISCORD_WEBHOOK must be a webhook URL/);
  const help = spawnSync(process.execPath, [CLI, "help", "relay"], { encoding: "utf8" });
  assert.match(help.stdout, /--pr {18}when the relay is done/);
  assert.match(help.stdout, /cli-baton notify setup/);
});

test("cli: notify --test sends one test message to a channel set in the config file (a local stand-in for ntfy)", async () => {
  const got = [];
  const server = createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got.push({ url: req.url, title: req.headers.title, body: b }); res.end("{}"); }); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const dir = mkdtempSync(join(tmpdir(), "notify-cfg-"));
    writeFileSync(join(dir, "clibaton.config.json"), JSON.stringify({ notify: { ntfy: `http://127.0.0.1:${server.address().port}/relays` } }));
    const env = { ...process.env, NODE_TEST_CONTEXT: "" };
    for (const k of Object.keys(env)) if (k.startsWith("CLI_BATON_")) delete env[k];
    const child = spawn(process.execPath, [CLI, "notify", "--test", "--config", join(dir, "clibaton.config.json")], { cwd: dir, env });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    const code = await new Promise((r) => child.on("close", r));
    assert.equal(code, 0, out);
    assert.match(out, /✓ ntfy \(127\.0\.0\.1:\d+\): sent/);
    assert.equal(got.length, 1);
    assert.equal(got[0].url, "/relays");
    assert.equal(got[0].title, `cli-baton - ${dir.split(/[\\/]/).at(-1)}: test message`);
    assert.match(got[0].body, /^A test message from cli-baton notify --test\./);
  } finally { server.close(); }
});

test("a relay that asks a question says so on the phone, under the same setting as stuck (D-355)", async () => {
  const { allowedNow } = await import("../src/notify.js");
  const m = notifyMessage({ project: "shop", status: "question", summary: "`npx vitest run` passes, and the work is ready, with a question: it changed what 4 existing tests expect. Accept the changes with x." });
  assert.equal(m.title, "cli-baton · shop: ready, with a question");
  assert.match(m.body, /ready, with a question: it changed what 4 existing tests expect\./);
  assert.equal(allowedNow("question", { notifyOn: new Set(["stuck"]) }), true);
  assert.equal(allowedNow("question", { notifyOn: new Set(["done"]) }), false);
});
