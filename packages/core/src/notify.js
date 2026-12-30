// Phone notifications (D-160): a relay that ends done, stuck, waiting for a usage reset or needing a
// review says so on ntfy, Telegram or Discord, besides the desktop notification. Each channel is
// set by an environment variable or the config file's `notify` section, never on the command line
// (a token in a command line ends up in shell history and process lists).
//
// What a message holds: the project folder's name, the relay's status, one line of summary and the
// pull request's link if there is one. Never code, diffs, file contents, tokens or the goal's text.
// A notification that fails is a warning, never a failure of the relay.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { delimiter, join } from "node:path";
import { configDir, readJsonFile, whyUnreadable, writePrivateFile } from "./settings.js";

const TIMEOUT_MS = 10000;
const APPRISE_MS = 30000;
const PHOTO_MS = 30000;
// Waits before the second and third try (D-283): seen for real, one connection in four cut off to ntfy.sh.
const RETRY_MS = [1500, 5000];
const NET = {
  ECONNRESET: "the connection was cut off", UND_ERR_SOCKET: "the connection was cut off", EPIPE: "the connection was cut off",
  ENOTFOUND: "no internet connection, or no such address", EAI_AGAIN: "no internet connection, or no such address", ENETUNREACH: "no internet connection", EHOSTUNREACH: "no internet connection",
  ECONNREFUSED: "nothing answers at that address", ETIMEDOUT: "no answer", UND_ERR_CONNECT_TIMEOUT: "no answer"
};
/** What went wrong with a request, in words, and whether trying again can help. */
function failure(e) {
  if (e?.name === "TimeoutError") return { text: `no answer in ${TIMEOUT_MS / 1000} s`, again: true };
  const code = e?.cause?.code ?? e?.cause?.errors?.[0]?.code;
  if (NET[code]) return { text: `${NET[code]} (${code})`, again: true };
  return { text: `${e?.message ?? e}${code ? ` (${code})` : ""}`, again: /^HTTP 50[234]$/.test(e?.message ?? "") };
}
const REPEAT_MS = 30 * 60000;   // the same message again within this is left out (D-267)

/**
 * Your channels, as `cli-baton notify setup` saved them (D-267): a file in your own config folder that only
 * you can read, never in a project, and never printed. { ntfy, telegram: { token, chat }, discord, slack, apprise: { tag } }
 */
export const notifyFile = (env = process.env) => join(configDir(env), "notify.json");
export const readSavedChannels = (env = process.env) => readJsonFile(notifyFile(env));
/** What to say when that file is there but can't be read (no message goes out by it), or null. */
export function savedProblem(env = process.env) {
  const why = whyUnreadable(notifyFile(env));
  return why && `${notifyFile(env)} can't be read (${why}), so the services saved there get no messages. Set them up again: cli-baton notify setup (the old file is kept next to it)`;
}
export function saveChannel(kind, value, env = process.env) {
  if (savedProblem(env)) renameSync(notifyFile(env), `${notifyFile(env)}.unreadable`);
  const all = readSavedChannels(env);
  if (value == null) delete all[kind]; else all[kind] = value;
  writePrivateFile(notifyFile(env), JSON.stringify(all, null, 2) + "\n");
  return all;
}

/** The Apprise command on this computer, or null (D-267): with it, every service Apprise knows works too. */
export function findApprise(env = process.env, platform = process.platform) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const names = platform === "win32" ? ["apprise.exe"] : ["apprise"];
  for (const d of String(env[key] ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean)) for (const n of names) { const f = join(d, n); if (existsSync(f)) return f; }
  return null;
}

/**
 * The channels set up: the environment first, then what `notify setup` saved (`saved`), then the `notify`
 * section of a config file you named:
 *   ntfy:     CLI_BATON_NTFY (a topic URL)                    or notify.ntfy
 *   Telegram: CLI_BATON_TELEGRAM_TOKEN + CLI_BATON_TELEGRAM_CHAT or notify.telegram.{token, chat}
 *   Discord:  CLI_BATON_DISCORD_WEBHOOK (a webhook URL)       or notify.discord
 *   Slack:    CLI_BATON_SLACK_WEBHOOK (an incoming webhook)   or notify.slack
 *   Apprise:  notify.apprise ({ tag } or true): the apprise command with your own Apprise setup
 * @returns {{ channels: Array<{kind: string, from: string}>, problems: string[] }}
 */
export function notifyChannels(env = process.env, config = {}, saved = {}) {
  const file = config && typeof config === "object" ? config : {}, mine = saved && typeof saved === "object" ? saved : {};
  const c = { ...file, ...Object.fromEntries(Object.entries(mine).filter(([, v]) => v != null)) };
  const fromOf = (e, k) => (String(env[e] ?? "").trim() ? "environment" : Object.hasOwn(mine, k) ? "your settings" : "config file");
  const pick = (e, v) => String(env[e] ?? "").trim() || (typeof v === "string" ? v.trim() : "");
  const channels = [], problems = [];
  const ntfy = pick("CLI_BATON_NTFY", c.ntfy);
  if (ntfy) { if (isHttpUrl(ntfy)) channels.push({ kind: "ntfy", url: ntfy, from: fromOf("CLI_BATON_NTFY", "ntfy") }); else problems.push("ntfy: CLI_BATON_NTFY must be a topic URL, like https://ntfy.sh/<your-topic>"); }
  const token = pick("CLI_BATON_TELEGRAM_TOKEN", c.telegram?.token), chat = pick("CLI_BATON_TELEGRAM_CHAT", c.telegram?.chat != null ? String(c.telegram.chat) : "");
  if (token || chat) {
    if (!token || !chat) problems.push(`Telegram: set both CLI_BATON_TELEGRAM_TOKEN and CLI_BATON_TELEGRAM_CHAT (${token ? "the chat" : "the token"} is missing)`);
    else if (!/^\d+:[\w-]+$/.test(token)) problems.push("Telegram: CLI_BATON_TELEGRAM_TOKEN doesn't look like a bot token (digits, a colon, then letters)");
    else channels.push({ kind: "telegram", token, chat, from: fromOf("CLI_BATON_TELEGRAM_TOKEN", "telegram") });
  }
  const discord = pick("CLI_BATON_DISCORD_WEBHOOK", c.discord);
  if (discord) { if (isDiscordWebhook(discord)) channels.push({ kind: "discord", url: discord, from: fromOf("CLI_BATON_DISCORD_WEBHOOK", "discord") }); else problems.push("Discord: CLI_BATON_DISCORD_WEBHOOK must be a webhook URL, like https://discord.com/api/webhooks/<id>/<token>"); }
  const slack = pick("CLI_BATON_SLACK_WEBHOOK", c.slack);
  if (slack) { if (isSlackWebhook(slack)) channels.push({ kind: "slack", url: slack, from: fromOf("CLI_BATON_SLACK_WEBHOOK", "slack") }); else problems.push("Slack: the webhook must be an incoming webhook URL, like https://hooks.slack.com/services/T…/B…/…"); }
  if (c.apprise) channels.push({ kind: "apprise", tag: typeof c.apprise === "object" && typeof c.apprise.tag === "string" && /^[\w,.-]{1,64}$/.test(c.apprise.tag) ? c.apprise.tag : null, from: Object.hasOwn(mine, "apprise") ? "your settings" : "config file" });
  return { channels, problems };
}

export function isHttpUrl(s) { try { const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && Boolean(u.hostname) && u.pathname.length > 1; } catch { return false; } }
export function isSlackWebhook(s) { try { const u = new URL(s); return u.protocol === "https:" && u.hostname === "hooks.slack.com" && /^\/services\/[\w/-]+$/.test(u.pathname); } catch { return false; } }
export function isDiscordWebhook(s) { try { const u = new URL(s); return u.protocol === "https:" && /^(?:\w+\.)?discord(?:app)?\.com$/.test(u.hostname) && u.pathname.startsWith("/api/webhooks/"); } catch { return false; } }

/** The channel as a person would name it, with no token or secret part of a URL. */
export function channelName(ch) {
  if (ch.kind === "ntfy") { try { return `ntfy (${new URL(ch.url).host})`; } catch { return "ntfy"; } }
  return { telegram: "Telegram", discord: "Discord", slack: "Slack", apprise: "Apprise" }[ch.kind] ?? ch.kind;
}

/**
 * One line of summary that is safe to send: the first sentence, with anything in backticks (a
 * command, a file, code) left out, and no more than 160 characters.
 */
export function summaryLine(text) {
  const s = String(text ?? "").split(/\n\s*\n/)[0].replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, "the check").replace(/\s+/g, " ").trim();
  const first = s.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? s;
  return first.length > 160 ? `${first.slice(0, 157).trimEnd()}…` : first;
}

const STATUS_TEXT = { done: "done", stuck: "couldn't be finished", question: "ready, with a question", waiting: "waiting for a usage reset", "needs-review": "needs review", "limit-soon": "close to a usage limit", test: "test message" };

/** The text of a message: project, status, one line, and the pull request's link. Nothing else. */
export function notifyMessage({ project, status, summary, pr } = {}) {
  const title = `cli-baton · ${String(project ?? "project").slice(0, 80)}: ${STATUS_TEXT[status] ?? status}`;
  const line = summaryLine(summary);
  const link = typeof pr === "string" && /^https:\/\/\S+$/.test(pr) ? pr : null;
  return { title, body: [line, link].filter(Boolean).join("\n") || STATUS_TEXT[status] || String(status) };
}

/** Removes anything secret from an error before it is shown: the Telegram token, webhook paths. */
function scrub(text, ch) {
  let s = String(text ?? "");
  if (ch.token) s = s.split(ch.token).join("<token>");
  if (ch.url) { try { const u = new URL(ch.url); s = s.split(ch.url).join(`${u.origin}/…`).split(u.pathname).join("/…"); } catch { /* keep */ } }
  return s.replace(/bot\d+:[\w-]+/g, "bot<token>").slice(0, 200);
}

async function sendOne(ch, msg, fetchFn, { run, env, keyboard = null, photo = null, pictures = [] }) {
  let res, signal = AbortSignal.timeout(TIMEOUT_MS);
  // Several pictures (D-321): before, after, phone. Telegram gets them as one album, then the text with its
  // buttons; Discord as files on its message. ntfy never does: its topics can be read by anyone.
  if (pictures.length > 1 && ch.kind === "telegram") {
    const form = new FormData();
    form.append("chat_id", String(ch.chat));
    form.append("media", JSON.stringify(pictures.slice(0, 10).map((p, i) => ({ type: "photo", media: `attach://p${i}`, ...(i === 0 ? { caption: msg.title.slice(0, 200) } : {}) }))));
    pictures.slice(0, 10).forEach((p, i) => form.append(`p${i}`, new Blob([p.png], { type: "image/png" }), `${p.name}.png`));
    await fetchFn(`${telegramApi(env)}/bot${ch.token}/sendMediaGroup`, { method: "POST", body: form, signal: AbortSignal.timeout(PHOTO_MS) }).catch(() => null);
  } else if (pictures.length === 1 && ch.kind === "telegram" && !photo) photo = pictures[0].png;
  if (pictures.length && ch.kind === "discord") {
    const form = new FormData();
    form.append("payload_json", JSON.stringify({ content: `**${msg.title}**\n${msg.body}`.slice(0, 1900), allowed_mentions: { parse: [] }, attachments: pictures.slice(0, 10).map((p, i) => ({ id: i, filename: `${p.name}.png` })) }));
    pictures.slice(0, 10).forEach((p, i) => form.append(`files[${i}]`, new Blob([p.png], { type: "image/png" }), `${p.name}.png`));
    const r = await fetchFn(ch.url, { method: "POST", body: form, signal: AbortSignal.timeout(PHOTO_MS) }).catch(() => null);
    if (r?.ok) return;
    signal = AbortSignal.timeout(TIMEOUT_MS); // the text alone, below
  }
  if (ch.kind === "ntfy") {
    // ntfy takes the body as the message; the title goes in a header, which must be plain ASCII.
    res = await fetchFn(ch.url, { method: "POST", body: msg.body, headers: { Title: msg.title.replace(/[^\x20-\x7e]/g, "-"), Tags: "baton" }, signal });
  } else if (ch.kind === "telegram") {
    // A picture of the result (D-272) goes only to your own Telegram chat, with the text as its caption.
    if (photo) {
      const form = new FormData();
      form.append("chat_id", String(ch.chat));
      form.append("caption", `${msg.title}\n${msg.body}`.slice(0, 1000));
      if (keyboard) form.append("reply_markup", JSON.stringify({ inline_keyboard: keyboard }));
      form.append("photo", new Blob([photo], { type: "image/png" }), "result.png");
      // With a time limit of its own: whatever happens to the picture, the text below still goes.
      const p = await fetchFn(`${telegramApi(env)}/bot${ch.token}/sendPhoto`, { method: "POST", body: form, signal: AbortSignal.timeout(PHOTO_MS) }).catch(() => null);
      if (p?.ok) return;
      signal = AbortSignal.timeout(TIMEOUT_MS);
    }
    // Buttons (D-268) only here: only Telegram can tell cli-baton who pressed them.
    res = await fetchFn(`${telegramApi(env)}/bot${ch.token}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: ch.chat, text: `${msg.title}\n${msg.body}`, disable_web_page_preview: true, ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) }), signal });
  } else if (ch.kind === "discord") {
    res = await fetchFn(ch.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: `**${msg.title}**\n${msg.body}`.slice(0, 1900), allowed_mentions: { parse: [] } }), signal });
  } else if (ch.kind === "slack") {
    res = await fetchFn(ch.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: slackText(`*${msg.title}*\n${msg.body}`).slice(0, 3000) }), signal });
  } else if (ch.kind === "apprise") {
    // Your own Apprise setup decides where it goes; cli-baton keeps no address or key for it.
    const bin = ch.bin ?? findApprise(env);
    if (!bin) throw new Error("the apprise command isn't on PATH any more");
    const r = await run({ bin, args: ["-t", msg.title, "-b", msg.body, ...(ch.tag ? ["-g", ch.tag] : [])], timeoutMs: APPRISE_MS, env });
    if (r.code !== 0) throw new Error(`apprise ended with exit code ${r.code}${r.code === 3 ? " (no service has that tag)" : r.code === 4 ? " (some services failed)" : ""}`);
    return;
  } else throw new Error(`unknown channel ${ch.kind}`);
  if (!res || !res.ok) throw new Error(`HTTP ${res?.status ?? "no response"}`);
}

/**
 * Slack acts on <!channel>, <!here>, <@someone> and <url|words> in a message's text (D-361): what a task or an agent
 * wrote could ping a whole channel or hide where a link goes. Escaped as Slack asks, it is shown as written.
 */
const slackText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Telegram's Bot API: api.telegram.org, or your own Bot API server (CLI_BATON_TELEGRAM_API), which tests use too. */
export const telegramApi = (env = process.env) => String(env?.CLI_BATON_TELEGRAM_API ?? "").replace(/\/+$/, "") || "https://api.telegram.org";

async function defaultRun(o) { const { runProcess } = await import("./process.js"); return runProcess(o); }

/**
 * The same message within REPEAT_MS is left out (D-267): a relay resumed again and again, or two relays
 * ending alike, would otherwise say the same thing over and over. Kept in `dir` (the shared state).
 */
function repeated(dir, msg, now) {
  if (!dir) return { seen: false, keep: () => {} };
  const file = join(dir, "notify-sent.json"), key = createHash("sha256").update(`${msg.title}\n${msg.body}`).digest("hex").slice(0, 32);
  let sent = {}; try { sent = JSON.parse(readFileSync(file, "utf8")) ?? {}; } catch { /* none yet */ }
  const fresh = Object.fromEntries(Object.entries(sent).filter(([, at]) => now - at < REPEAT_MS));
  return { seen: Boolean(fresh[key]), keep: () => { try { writePrivateFile(file, JSON.stringify({ ...fresh, [key]: now })); } catch { /* a notification never stops a relay */ } } };
}

/**
 * Sends one message to every channel set up. Never throws: each channel's result comes back, and a
 * failure is a warning for the caller to print. `saved`: what `notify setup` saved; `dedupeDir`: where
 * messages already sent are remembered, so a repeat is left out (the test message always goes).
 * @returns {Promise<Array<{channel: string, ok: boolean, error?: string}>>}
 */
export async function sendNotification(message, { env = process.env, config = {}, saved = {}, dedupeDir = null, only = null, now = Date.now(), fetch: fetchFn = globalThis.fetch, run = defaultRun, telegramKeyboard = null, telegramPhoto = null, pictures = [], privateNote = null, retryMs = RETRY_MS } = {}) {
  const { channels } = notifyChannels(env, config, saved);
  const msg = notifyMessage(message);
  const rep = message?.status === "test" ? { seen: false, keep: () => {} } : repeated(dedupeDir, msg, now);
  if (rep.seen) return [];
  const results = await Promise.all(channels.filter((ch) => !only || ch.kind === only).map(async (ch) => {
    for (let tries = 1; ; tries++) {
      // Text only for your own chats (D-321): the last lines of a check never go to a public ntfy topic.
      const m = privateNote && (ch.kind === "telegram" || ch.kind === "discord") ? { ...msg, body: `${msg.body}\n\n${privateNote}` } : msg;
      try { await sendOne(ch, m, fetchFn, { run, env, keyboard: ch.kind === "telegram" ? telegramKeyboard : null, photo: ch.kind === "telegram" ? telegramPhoto : null, pictures: tries === 1 && (ch.kind === "telegram" || ch.kind === "discord") ? pictures : [] }); return { channel: channelName(ch), ok: true }; }
      catch (e) {
        const f = failure(e);
        if (!f.again || tries > retryMs.length) return { channel: channelName(ch), ok: false, error: scrub(f.text + (tries > 1 ? `, ${tries} tries` : ""), ch) };
        await new Promise((r) => setTimeout(r, retryMs[tries - 1]));
      }
    }
  }));
  if (results.some((r) => r.ok)) rep.keep();
  return results;
}

/** Whether `at` (a Date) is inside quiet hours like "22:00-07:00", by this computer's clock. */
export function inQuietHours(quiet, at = new Date()) {
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(String(quiet ?? ""));
  if (!m) return false;
  const t = at.getHours() * 60 + at.getMinutes(), a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
  return a < b ? t >= a && t < b : t >= a || t < b;
}

/**
 * Whether a phone message about `status` goes out now (D-266): it is one of the events in your
 * notify-on setting, and it isn't quiet hours. The test message always goes.
 */
export function allowedNow(status, { notifyOn = null, quiet = null, now = new Date() } = {}) {
  if (status === "test") return true;
  // A question (D-355) comes where a stuck relay would: the same setting covers both.
  if (notifyOn && !notifyOn.has(status === "question" ? "stuck" : status)) return false;
  return !inQuietHours(quiet, now);
}

/** The statuses that send a phone notification. */
export const NOTIFY_STATUSES = new Set(["done", "stuck", "question", "waiting", "needs-review"]);
