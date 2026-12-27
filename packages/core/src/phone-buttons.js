// Buttons on the phone (D-268): Stop, Keep going and Undo under a Telegram message, answered by the watcher.
//
// No port is opened: the watcher asks Telegram for button presses (getUpdates, long polling), only while a
// button is waiting, and only for button presses. Only the chat `notify setup` saved may press. Every button
// works once and expires after a day. Undo asks again before it changes a file. A message typed to the bot
// is never a command, whatever it says. ntfy topics can be read by anyone who knows the name, Discord and
// Slack webhooks only send: none of them get buttons.
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { readJsonFile, writePrivateFile } from "./settings.js";
import { telegramApi } from "./notify.js";

export const BUTTON_MS = 24 * 3600000;
const POLL_S = 25;

const fileOf = (dir) => join(dir, "telegram-buttons.json");
const LABEL = { stop: "Stop", keep: "Keep going", undo: "Undo", "undo-yes": "Yes, undo", "undo-no": "No" };

/** The buttons a relay's message gets, by its status; Undo only for a folder without git (in git the work is on a branch). */
export function actionsFor(status, relay) {
  const undo = relay?.plain ? ["undo"] : [];
  if (status === "waiting") return ["stop"];
  if (status === "stuck") return ["keep", ...undo];
  if (status === "done" || status === "needs-review") return undo;
  return [];
}

function load(dir, now) {
  const j = readJsonFile(fileOf(dir));
  const buttons = Object.fromEntries(Object.entries(j.buttons ?? {}).filter(([, b]) => b && b.expires > now));
  return { offset: Number(j.offset) || 0, buttons };
}
const save = (dir, s) => writePrivateFile(fileOf(dir), JSON.stringify(s));

/**
 * Changes the file, one process at a time: a relay adds buttons while the watcher takes them, and a write
 * from an older reading would bring a pressed button back. Held for a few milliseconds; a lock left by a
 * crash is taken over after five seconds.
 */
function change(dir, now, fn) {
  const lock = `${fileOf(dir)}.lock`, end = Date.now() + 10000;
  mkdirSync(dir, { recursive: true });
  for (;;) {
    try { closeSync(openSync(lock, "wx")); break; } catch (e) {
      // Windows says EPERM or EBUSY while another process is just removing it.
      if (!["EEXIST", "EPERM", "EBUSY"].includes(e.code) || Date.now() > end) throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > 5000) rmSync(lock, { force: true }); } catch { /* gone, or going */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try { const s = load(dir, now), r = fn(s); save(dir, s); return r; } finally { rmSync(lock, { force: true, maxRetries: 5, retryDelay: 10 }); }
}

/** Whether any button still waits for a press (the watcher polls only then). */
export const buttonsWaiting = (dir, now = Date.now()) => Object.keys(load(dir, now).buttons).length > 0;

/**
 * Makes one-time buttons for `actions` and keeps them in the shared state. Returns Telegram's
 * inline_keyboard, or null for none. Each button has a token of its own (callback data is at most 64 bytes).
 */
export function makeButtons(dir, actions, { relay, chat, group = randomBytes(6).toString("base64url"), now = Date.now() } = {}) {
  // Only a private chat (its id is the person's own, a plain number) can press: a group or channel can't.
  if (!dir || !actions?.length || !/^\d+$/.test(String(chat ?? ""))) return null;
  return change(dir, now, (s) => [actions.map((action) => {
    const token = randomBytes(16).toString("base64url");
    s.buttons[token] = { action, relay: relay ?? null, chat: String(chat), group, expires: now + BUTTON_MS };
    return { text: LABEL[action] ?? action, callback_data: `b:${token}` };
  })]);
}

/** Takes a pressed button out (once only), with the others of its message. Returns it, or null. */
export function takeButton(dir, token, now = Date.now()) {
  return change(dir, now, (s) => {
    const b = Object.hasOwn(s.buttons, token) ? s.buttons[token] : null;
    if (b) for (const [t, x] of Object.entries(s.buttons)) if (x.group === b.group) delete s.buttons[t];
    return b;
  });
}

async function api(env, fetchFn, token, method, body, timeoutMs = 15000) {
  const res = await fetchFn(`${telegramApi(env)}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  let j = null; try { j = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !j?.ok) throw new Error(`Telegram answered HTTP ${res.status}`);
  return j.result;
}

/**
 * Answers one update. Anything but a button press from the saved chat is left alone: a typed message, a
 * press from another chat, a used or expired button. `act(action, button)` does the work and returns the
 * words to show, and maybe follow-up buttons ({ text, actions }).
 */
export async function answerUpdate(u, { dir, chat, token, env, fetch: fetchFn, act, now = Date.now() }) {
  const q = u?.callback_query;
  if (!q) return { ignored: "not a button press" };
  const from = String(q.from?.id ?? ""), where = String(q.message?.chat?.id ?? "");
  const answer = (text) => api(env, fetchFn, token, "answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text } : {}) }).catch(() => {});
  if (from !== String(chat) || where !== String(chat)) { await answer(); return { ignored: "not your chat" }; }
  const m = /^b:([\w-]{16,40})$/.exec(String(q.data ?? ""));
  const b = m && takeButton(dir, m[1], now);
  if (!b || b.chat !== String(chat)) { await answer("That button has already been used, or it expired."); return { ignored: "used or expired" }; }
  let r;
  try { r = await act(b.action, b); } catch (e) { r = { text: `That didn't work: ${String(e?.message ?? e).slice(0, 200)}` }; }
  const keyboard = r?.actions?.length ? makeButtons(dir, r.actions, { relay: b.relay, chat, now }) : null;
  await answer(r?.short ?? null);
  // The message now says what happened, and has no buttons left but any new ones.
  await api(env, fetchFn, token, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: `${q.message.text ?? ""}\n\n${r?.text ?? "Done."}`.slice(0, 4000), ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) }).catch(() => {});
  return { action: b.action, text: r?.text };
}

/**
 * One round of polling: asks Telegram for button presses (waits up to `waitS` seconds) and answers them.
 * Returns how many updates came. The offset is kept, so an update is answered once.
 */
export async function pollOnce({ dir, channel, env = process.env, fetch: fetchFn = globalThis.fetch, act, waitS = POLL_S, now = Date.now }) {
  const s = load(dir, now());
  const updates = await api(env, fetchFn, channel.token, "getUpdates", { offset: s.offset || undefined, timeout: waitS, allowed_updates: ["callback_query"] }, (waitS + 10) * 1000);
  let offset = s.offset;
  for (const u of updates ?? []) {
    offset = Math.max(offset, Number(u.update_id) + 1);
    // Kept before answering, so a crash halfway never answers the same press twice.
    change(dir, now(), (cur) => { cur.offset = offset; });
    await answerUpdate(u, { dir, chat: channel.chat, token: channel.token, env, fetch: fetchFn, act, now: now() });
  }
  return (updates ?? []).length;
}

/**
 * The watcher's loop: polls while a button waits, else looks again every `idleMs`. Returns { close }.
 * A failure (no network, Telegram down) waits a minute and tries again; it never stops the watcher.
 */
export function startPolling({ dir, channel, env = process.env, fetch: fetchFn = globalThis.fetch, act, idleMs = 10000, onError = () => {} }) {
  let stopped = false, timer = null;
  const loop = async () => {
    if (stopped) return;
    let wait = idleMs;
    // Read each time: a channel set up after the watcher started works without a restart.
    const ch = typeof channel === "function" ? channel() : channel;
    try { if (ch && buttonsWaiting(dir)) { await pollOnce({ dir, channel: ch, env, fetch: fetchFn, act }); wait = 0; } } catch (e) { onError(e); wait = 60000; }
    if (!stopped) { timer = setTimeout(loop, wait); timer.unref?.(); }
  };
  timer = setTimeout(loop, 0); timer.unref?.();
  return { close: () => { stopped = true; clearTimeout(timer); } };
}

/**
 * What each button does, for the watcher. `stop`: pause everything, with its work saved (cli-baton pause).
 * `keep`: lift the pause and resume this relay. `undo`: ask again; `undo-yes`: put the folder back.
 */
export function buttonActions({ sharedDir, resume, now = Date.now }) {
  return async (action, b) => {
    const r = b.relay ?? {};
    if (action === "stop") {
      const { pause } = await import("./pause.js");
      pause(sharedDir);
      return { text: "Stopped: every relay saves its work and waits. Nothing starts until then: Keep going carries on with this one, cli-baton resume on your computer with all of them.", short: "Stopped", actions: ["keep"] };
    }
    if (action === "keep") {
      const { unpause } = await import("./pause.js"), { listRelays, relayActive } = await import("./relay.js"), { projectStateDir } = await import("./plain-folder.js");
      unpause(sharedDir);
      if (!r.path) return { text: "Going on: cli-baton isn't paused any more.", short: "Going on" };
      const all = listRelays({ stateDir: projectStateDir(r.path) }), st = r.id ? all.find((x) => x.id === r.id) : all.at(-1);
      if (!st) return { text: "Going on, but that relay can't be found any more.", short: "Going on" };
      if (st.status === "done") return { text: "That relay is already done.", short: "Already done" };
      if (relayActive(st)) return { text: "That relay is already working again.", short: "Already working" };
      const started = await resume({ cwd: r.path, id: st.id ?? r.id ?? null });
      return { text: `Going on: the relay is working again${started?.pid ? ` (pid ${started.pid})` : ""}.`, short: "Going on" };
    }
    if (action === "undo") {
      const { prepareUndo } = await import("./changes.js");
      const p = await prepareUndo(r.path);
      if (!p.files.length) return { text: "Nothing to undo: every file is already as it was.", short: "Nothing to undo" };
      const n = p.files.length;
      return { text: `Undo puts ${n} file${n === 1 ? "" : "s"} back as ${n === 1 ? "it was" : "they were"} before the relay${p.kept.length ? `, and keeps the ${p.kept.length} you changed since` : ""}. Sure?`, short: "Sure?", actions: ["undo-yes", "undo-no"] };
    }
    if (action === "undo-yes") {
      const { prepareUndo, runUndo } = await import("./changes.js");
      const p = await prepareUndo(r.path);
      const done = await runUndo(p.root);
      // How many, never which: a file's name is not for a message (D-160).
      const n = done.restored.length + done.removed.length, k = done.kept.length, f = done.failed.length;
      return { text: `${n} file${n === 1 ? " is back as it was" : "s are back as they were"} before the relay${k ? `; ${k} you changed since ${k === 1 ? "is" : "are"} kept` : ""}${f ? `; ${f} could not be put back (open in a program?)` : ""}. On your computer, cli-baton changes lists them, and cli-baton undo brings the work back.`, short: "Undone" };
    }
    if (action === "undo-no") return { text: "Left as it is.", short: "Left as it is" };
    void now;
    return { text: "cli-baton doesn't know that button." };
  };
}
