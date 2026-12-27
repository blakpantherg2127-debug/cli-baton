// Buttons on the phone (D-268): Stop, Keep going and Undo under a Telegram message, answered by the
// watcher through outgoing polling only. Only the saved chat may press; each button works once and
// expires; Undo asks again; typed text is never a command; ntfy, Discord and Slack get no buttons.
// A fake fetch and a stand-in Telegram server only: no real bot, account or message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { actionsFor, makeButtons, takeButton, answerUpdate, pollOnce, buttonActions, buttonsWaiting, BUTTON_MS } from "../src/phone-buttons.js";
import { sendNotification } from "../src/notify.js";
import { pausedSince, pause } from "../src/pause.js";
import { startJob, endJob, projectStateDir } from "../src/plain-folder.js";
import { writeRelay } from "../src/relay.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const TOKEN = ["98765", "AAH-buttons-secret-part-abcdef"].join(":");
const CHAT = "4242";

function fakeFetch() {
  const calls = [];
  const fn = async (url, init) => { calls.push({ method: String(url).split("/").pop(), body: init?.body ? JSON.parse(init.body) : null }); return { ok: true, status: 200, json: async () => ({ ok: true, result: true }) }; };
  fn.calls = calls;
  return fn;
}
const press = (data, { from = CHAT, chat = CHAT, id = "q1" } = {}) => ({ update_id: 1, callback_query: { id, data, from: { id: Number(from) }, message: { message_id: 7, chat: { id: Number(chat) }, text: "cli-baton · shop: stuck" } } });
const tokenOf = (kb, i = 0) => kb[0][i].callback_data;

test("which buttons a message gets: Stop while waiting, Keep going when stuck, Undo only without git", () => {
  assert.deepEqual(actionsFor("waiting", {}), ["stop"]);
  assert.deepEqual(actionsFor("stuck", { plain: false }), ["keep"]);
  assert.deepEqual(actionsFor("stuck", { plain: true }), ["keep", "undo"]);
  assert.deepEqual(actionsFor("done", { plain: true }), ["undo"]);
  assert.deepEqual(actionsFor("done", { plain: false }), []);
  assert.deepEqual(actionsFor("test", {}), []);
});

test("buttons are one-time tokens that fit Telegram's 64 bytes, kept where only you can read them, and expire", () => {
  const dir = tmp("buttons-"), now = Date.UTC(2026, 11, 27);
  const kb = makeButtons(dir, ["keep", "undo"], { relay: { path: "/p", id: "r1" }, chat: CHAT, now });
  assert.deepEqual(kb[0].map((b) => b.text), ["Keep going", "Undo"]);
  for (const b of kb[0]) assert.ok(Buffer.byteLength(b.callback_data) <= 64);
  assert.notEqual(kb[0][0].callback_data, kb[0][1].callback_data);
  if (process.platform !== "win32") assert.equal(statSync(join(dir, "telegram-buttons.json")).mode & 0o077, 0);
  assert.equal(buttonsWaiting(dir, now), true);
  assert.equal(buttonsWaiting(dir, now + BUTTON_MS + 1), false, "a day later they are gone");
  // Pressing one takes every button of that message away.
  const t = tokenOf(kb, 0).slice(2);
  assert.equal(takeButton(dir, t, now).action, "keep");
  assert.equal(takeButton(dir, t, now), null, "once only");
  assert.equal(takeButton(dir, tokenOf(kb, 1).slice(2), now), null, "its neighbour went with it");
});

test("only the saved chat may press; typed text, other chats, used and expired buttons do nothing", async () => {
  const dir = tmp("buttons-chat-"), f = fakeFetch(), acted = [];
  const act = async (a) => { acted.push(a); return { text: "ok" }; };
  const o = { dir, chat: CHAT, token: TOKEN, env: {}, fetch: f, act };
  const kb = makeButtons(dir, ["stop"], { chat: CHAT });
  assert.deepEqual(await answerUpdate({ update_id: 1, message: { chat: { id: Number(CHAT) }, text: "stop" } }, o), { ignored: "not a button press" });
  assert.deepEqual(await answerUpdate({ update_id: 2, message: { chat: { id: Number(CHAT) }, text: "/undo everything" } }, o), { ignored: "not a button press" });
  assert.deepEqual(await answerUpdate(press(tokenOf(kb), { from: "999", chat: "999" }), o), { ignored: "not your chat" });
  assert.deepEqual(await answerUpdate(press(tokenOf(kb), { from: "999" }), o), { ignored: "not your chat" }, "someone else in the same chat");
  assert.deepEqual(acted, [], "nothing happened yet");
  assert.equal((await answerUpdate(press(tokenOf(kb)), o)).action, "stop");
  assert.deepEqual(await answerUpdate(press(tokenOf(kb)), o), { ignored: "used or expired" });
  assert.deepEqual(acted, ["stop"], "it acted once");
  assert.deepEqual(await answerUpdate(press("b:made-up-token-1234567890"), o), { ignored: "used or expired" });
  const old = makeButtons(dir, ["stop"], { chat: CHAT, now: Date.now() - BUTTON_MS - 1000 });
  assert.deepEqual(await answerUpdate(press(tokenOf(old)), o), { ignored: "used or expired" });
  // Every press is answered (so the phone stops spinning), and the message loses its buttons.
  assert.ok(f.calls.filter((c) => c.method === "answerCallbackQuery").length >= 4);
  const edit = f.calls.find((c) => c.method === "editMessageText");
  assert.match(edit.body.text, /cli-baton · shop: stuck\n\nok/);
  assert.equal(edit.body.reply_markup, undefined);
});

test("Stop pauses everything with its work saved and offers Keep going; Keep going lifts it and resumes that relay", async () => {
  const shared = tmp("buttons-shared-"), path = tmp("buttons-proj-"), resumed = [];
  const act = buttonActions({ sharedDir: shared, resume: async (x) => { resumed.push(x); return { pid: 123 }; } });
  const stop = await act("stop", { relay: { path, id: "r1" } });
  assert.ok(pausedSince(shared));
  assert.deepEqual(stop.actions, ["keep"]);
  writeRelay({ stateDir: projectStateDir(path) }, { version: 1, id: "r1", status: "paused", pid: 999999, branch: "baton/relay-r1", turns: [] });
  const keep = await act("keep", { relay: { path, id: "r1" } });
  assert.equal(pausedSince(shared), null);
  assert.deepEqual(resumed, [{ cwd: path, id: "r1" }]);
  assert.match(keep.text, /working again \(pid 123\)/);
  writeRelay({ stateDir: projectStateDir(path) }, { version: 1, id: "r1", status: "done", branch: "baton/relay-r1", turns: [] });
  pause(shared);
  assert.match((await act("keep", { relay: { path, id: "r1" } })).text, /already done/);
  assert.equal(resumed.length, 1);
});

test("Undo asks again, and changes nothing until Yes", async () => {
  const shared = tmp("buttons-undo-shared-"), root = tmp("buttons-undo-folder-");
  const prev = process.env.CLI_BATON_STATE_DIR;
  process.env.CLI_BATON_STATE_DIR = join(shared, "state");
  try {
    writeFileSync(join(root, "notes.txt"), "mine\n");
    await startJob(root);
    writeFileSync(join(root, "notes.txt"), "the relay's\n");
    writeFileSync(join(root, "added.txt"), "new\n");
    await endJob(root);
    const act = buttonActions({ sharedDir: shared, resume: async () => ({}) });
    const ask = await act("undo", { relay: { path: root, plain: true } });
    assert.match(ask.text, /Undo puts 2 files back as they were before the relay\. Sure\?/);
    assert.deepEqual(ask.actions, ["undo-yes", "undo-no"]);
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "the relay's\n", "nothing changed by asking");
    assert.equal((await act("undo-no", { relay: { path: root, plain: true } })).text, "Left as it is.");
    assert.equal(existsSync(join(root, "added.txt")), true);
    const yes = await act("undo-yes", { relay: { path: root, plain: true } });
    assert.match(yes.text, /2 files are back as they were before the relay/);
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "mine\n");
    assert.equal(existsSync(join(root, "added.txt")), false);
  } finally { if (prev == null) delete process.env.CLI_BATON_STATE_DIR; else process.env.CLI_BATON_STATE_DIR = prev; }
});

test("what an undo says on the phone holds no file names, only how many", async () => {
  const shared = tmp("buttons-names-shared-"), root = tmp("buttons-names-folder-");
  const prev = process.env.CLI_BATON_STATE_DIR;
  process.env.CLI_BATON_STATE_DIR = join(shared, "state");
  try {
    writeFileSync(join(root, "notes.txt"), "mine\n");
    writeFileSync(join(root, "salary-2026.txt"), "one\n");
    await startJob(root);
    writeFileSync(join(root, "notes.txt"), "the relay's\n");
    writeFileSync(join(root, "salary-2026.txt"), "two\n");
    await endJob(root);
    writeFileSync(join(root, "salary-2026.txt"), "mine again\n");
    const act = buttonActions({ sharedDir: shared, resume: async () => ({}) });
    const yes = await act("undo-yes", { relay: { path: root, plain: true } });
    assert.match(yes.text, /1 file is back as it was before the relay; 1 you changed since is kept/);
    assert.doesNotMatch(yes.text, /salary|notes/);
    assert.equal(readFileSync(join(root, "salary-2026.txt"), "utf8"), "mine again\n");
  } finally { if (prev == null) delete process.env.CLI_BATON_STATE_DIR; else process.env.CLI_BATON_STATE_DIR = prev; }
});

test("a relay adding buttons while the watcher takes one: none is lost, and a pressed one doesn't come back", { timeout: 60000 }, async () => {
  const dir = tmp("buttons-race-"), lib = new URL("../src/phone-buttons.js", import.meta.url).href;
  const code = `const { makeButtons } = await import(${JSON.stringify(lib)}); for (let i = 0; i < 25; i++) makeButtons(${JSON.stringify(dir)}, ["stop"], { chat: "1" });`;
  const first = Array.from({ length: 25 }, () => tokenOf(makeButtons(dir, ["keep"], { chat: "1" })).slice(2));
  const kids = [1, 2, 3].map(() => new Promise((res) => spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" }).on("close", res)));
  for (const t of first) { assert.ok(takeButton(dir, t)); await new Promise((r) => setTimeout(r, 8)); }
  assert.deepEqual(await Promise.all(kids), [0, 0, 0]);
  const left = Object.values(JSON.parse(readFileSync(join(dir, "telegram-buttons.json"), "utf8")).buttons).map((b) => b.action);
  assert.equal(left.filter((a) => a === "stop").length, 75, "every new one is there");
  assert.equal(left.filter((a) => a === "keep").length, 0, "every pressed one is gone");
});

test("a chat that isn't yours alone gets no buttons: nobody could press them", () => {
  const dir = tmp("buttons-group-");
  for (const chat of ["-1001234", "@a_channel", ""]) assert.equal(makeButtons(dir, ["stop"], { chat }), null, chat);
  assert.equal(buttonsWaiting(dir), false);
});

test("Undo's follow-up buttons are new ones; the first Undo can't be pressed twice", async () => {
  const dir = tmp("buttons-follow-"), f = fakeFetch();
  const kb = makeButtons(dir, ["undo"], { chat: CHAT, relay: { path: "/x", plain: true } });
  const act = async (a) => (a === "undo" ? { text: "Sure?", actions: ["undo-yes", "undo-no"] } : { text: a });
  await answerUpdate(press(tokenOf(kb)), { dir, chat: CHAT, token: TOKEN, env: {}, fetch: f, act });
  const next = f.calls.find((c) => c.method === "editMessageText").body.reply_markup.inline_keyboard;
  assert.deepEqual(next[0].map((b) => b.text), ["Yes, undo", "No"]);
  assert.deepEqual(await answerUpdate(press(tokenOf(kb)), { dir, chat: CHAT, token: TOKEN, env: {}, fetch: f, act }), { ignored: "used or expired" });
  assert.equal((await answerUpdate(press(next[0][0].callback_data), { dir, chat: CHAT, token: TOKEN, env: {}, fetch: f, act })).action, "undo-yes");
});

test("buttons go only to Telegram; ntfy, Discord and Slack get the same text without them", async () => {
  const f = fakeFetch();
  const kb = [[{ text: "Stop", callback_data: "b:abc" }]];
  await sendNotification({ project: "shop", status: "waiting", summary: "Every agent is at its usage limit." }, { env: {}, saved: { telegram: { token: TOKEN, chat: CHAT }, ntfy: "https://ntfy.sh/topic", discord: "https://discord.com/api/webhooks/1/x", slack: "https://hooks.slack.com/services/T/B/x" }, fetch: f, telegramKeyboard: kb });
  const tg = f.calls.find((c) => c.method === "sendMessage");
  assert.deepEqual(tg.body.reply_markup, { inline_keyboard: kb });
  for (const c of f.calls.filter((x) => x.method !== "sendMessage")) assert.doesNotMatch(JSON.stringify(c.body ?? ""), /callback_data|inline_keyboard/);
});

/** A stand-in Telegram: getUpdates hands out `updates` once each, and every call is recorded. */
async function standInTelegram(updates) {
  const calls = [];
  const server = createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const method = req.url.split("/").pop(), body = b ? JSON.parse(b) : {};
      calls.push({ method, body, url: req.url });
      res.setHeader("content-type", "application/json");
      if (method === "getUpdates") {
        const next = updates.filter((u) => u.update_id >= (body.offset ?? 0));
        updates.splice(0, updates.length, ...updates.filter((u) => !next.includes(u)));
        if (!next.length) return setTimeout(() => res.end(JSON.stringify({ ok: true, result: [] })), 300);
        return res.end(JSON.stringify({ ok: true, result: next }));
      }
      res.end(JSON.stringify({ ok: true, result: true }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { calls, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test("polling: only button presses are asked for, the offset is kept, and each press is answered once", async () => {
  const dir = tmp("buttons-poll-");
  const kb = makeButtons(dir, ["stop"], { chat: CHAT });
  const tg = await standInTelegram([{ ...press(tokenOf(kb)), update_id: 41 }]);
  try {
    const acted = [];
    const n = await pollOnce({ dir, channel: { token: TOKEN, chat: CHAT }, env: { CLI_BATON_TELEGRAM_API: tg.url }, act: async (a) => { acted.push(a); return { text: "stopped" }; }, waitS: 1 });
    assert.equal(n, 1);
    assert.deepEqual(acted, ["stop"]);
    const first = tg.calls.find((c) => c.method === "getUpdates");
    assert.deepEqual(first.body.allowed_updates, ["callback_query"]);
    await pollOnce({ dir, channel: { token: TOKEN, chat: CHAT }, env: { CLI_BATON_TELEGRAM_API: tg.url }, act: async () => ({}), waitS: 1 });
    assert.equal(tg.calls.filter((c) => c.method === "getUpdates").at(-1).body.offset, 42, "the next poll starts after the press");
    assert.deepEqual(acted, ["stop"]);
  } finally { tg.close(); }
});

test("the running watcher answers a Stop press from your phone: cli-baton pauses", { timeout: 90000 }, async () => {
  const home = tmp("buttons-watch-home-"), state = join(home, "state"), config = join(home, "config");
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "notify.json"), JSON.stringify({ telegram: { token: TOKEN, chat: CHAT } }));
  const kb = makeButtons(state, ["stop"], { chat: CHAT, relay: { path: home } });
  const tg = await standInTelegram([{ ...press(tokenOf(kb)), update_id: 5 }]);
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: state, CLI_BATON_CONFIG_DIR: config, CLI_BATON_TELEGRAM_API: tg.url, CLI_BATON_NO_TIP: "1" };
  for (const k of ["CLI_BATON_NTFY", "CLI_BATON_TELEGRAM_TOKEN", "CLI_BATON_TELEGRAM_CHAT"]) delete env[k];
  const child = spawn(process.execPath, [CLI, "watch", "--log", join(home, "watch.log")], { env, stdio: "ignore" });
  try {
    const end = Date.now() + 60000;
    // The pause comes first, the answer to the phone right after it: wait for both.
    while (Date.now() < end && !(pausedSince(state) && tg.calls.some((c) => c.method === "answerCallbackQuery"))) await new Promise((r) => setTimeout(r, 200));
    assert.ok(pausedSince(state), `paused by the button; watch log:\n${existsSync(join(home, "watch.log")) ? readFileSync(join(home, "watch.log"), "utf8") : ""}`);
    assert.ok(tg.calls.some((c) => c.method === "answerCallbackQuery"));
    assert.ok(tg.calls.every((c) => !c.url.includes("buttons-secret-part") || c.url.startsWith(`/bot${TOKEN}/`)), "the token only goes to Telegram");
  } finally { child.kill(); tg.close(); }
});
