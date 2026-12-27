// Phone notifications (D-160): a relay that ends done, stuck, waiting for a usage reset or needing a
// review says so on ntfy, Telegram or Discord, besides the desktop notification. Each channel is
// set by an environment variable or the config file's `notify` section, never on the command line
// (a token in a command line ends up in shell history and process lists).
//
// What a message holds: the project folder's name, the relay's status, one line of summary and the
// pull request's link if there is one. Never code, diffs, file contents, tokens or the goal's text.
// A notification that fails is a warning, never a failure of the relay.

const TIMEOUT_MS = 10000;

/**
 * The channels set up, from the environment first, then the config file's `notify` section:
 *   ntfy:     CLI_BATON_NTFY (a topic URL)                    or notify.ntfy
 *   Telegram: CLI_BATON_TELEGRAM_TOKEN + CLI_BATON_TELEGRAM_CHAT or notify.telegram.{token, chat}
 *   Discord:  CLI_BATON_DISCORD_WEBHOOK (a webhook URL)       or notify.discord
 * @returns {{ channels: Array<{kind: string}>, problems: string[] }}
 */
export function notifyChannels(env = process.env, config = {}) {
  const c = config && typeof config === "object" ? config : {};
  const pick = (e, v) => String(env[e] ?? "").trim() || (typeof v === "string" ? v.trim() : "");
  const channels = [], problems = [];
  const ntfy = pick("CLI_BATON_NTFY", c.ntfy);
  if (ntfy) { if (isHttpUrl(ntfy)) channels.push({ kind: "ntfy", url: ntfy }); else problems.push("ntfy: CLI_BATON_NTFY must be a topic URL, like https://ntfy.sh/<your-topic>"); }
  const token = pick("CLI_BATON_TELEGRAM_TOKEN", c.telegram?.token), chat = pick("CLI_BATON_TELEGRAM_CHAT", c.telegram?.chat != null ? String(c.telegram.chat) : "");
  if (token || chat) {
    if (!token || !chat) problems.push(`Telegram: set both CLI_BATON_TELEGRAM_TOKEN and CLI_BATON_TELEGRAM_CHAT (${token ? "the chat" : "the token"} is missing)`);
    else if (!/^\d+:[\w-]+$/.test(token)) problems.push("Telegram: CLI_BATON_TELEGRAM_TOKEN doesn't look like a bot token (digits, a colon, then letters)");
    else channels.push({ kind: "telegram", token, chat });
  }
  const discord = pick("CLI_BATON_DISCORD_WEBHOOK", c.discord);
  if (discord) { if (isDiscordWebhook(discord)) channels.push({ kind: "discord", url: discord }); else problems.push("Discord: CLI_BATON_DISCORD_WEBHOOK must be a webhook URL, like https://discord.com/api/webhooks/<id>/<token>"); }
  return { channels, problems };
}

function isHttpUrl(s) { try { const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && Boolean(u.hostname) && u.pathname.length > 1; } catch { return false; } }
function isDiscordWebhook(s) { try { const u = new URL(s); return u.protocol === "https:" && /^(?:\w+\.)?discord(?:app)?\.com$/.test(u.hostname) && u.pathname.startsWith("/api/webhooks/"); } catch { return false; } }

/** The channel as a person would name it, with no token or secret part of a URL. */
export function channelName(ch) {
  if (ch.kind === "ntfy") { try { return `ntfy (${new URL(ch.url).host})`; } catch { return "ntfy"; } }
  return ch.kind === "telegram" ? "Telegram" : ch.kind === "discord" ? "Discord" : ch.kind;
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

const STATUS_TEXT = { done: "done", stuck: "stuck", waiting: "waiting for a usage reset", "needs-review": "needs review", test: "test message" };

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

async function sendOne(ch, msg, fetchFn) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let res;
  if (ch.kind === "ntfy") {
    // ntfy takes the body as the message; the title goes in a header, which must be plain ASCII.
    res = await fetchFn(ch.url, { method: "POST", body: msg.body, headers: { Title: msg.title.replace(/[^\x20-\x7e]/g, "-"), Tags: "baton" }, signal });
  } else if (ch.kind === "telegram") {
    res = await fetchFn(`https://api.telegram.org/bot${ch.token}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: ch.chat, text: `${msg.title}\n${msg.body}`, disable_web_page_preview: true }), signal });
  } else if (ch.kind === "discord") {
    res = await fetchFn(ch.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: `**${msg.title}**\n${msg.body}`.slice(0, 1900), allowed_mentions: { parse: [] } }), signal });
  } else throw new Error(`unknown channel ${ch.kind}`);
  if (!res || !res.ok) throw new Error(`HTTP ${res?.status ?? "no response"}`);
}

/**
 * Sends one message to every channel set up. Never throws: each channel's result comes back, and a
 * failure is a warning for the caller to print.
 * @returns {Promise<Array<{channel: string, ok: boolean, error?: string}>>}
 */
export async function sendNotification(message, { env = process.env, config = {}, fetch: fetchFn = globalThis.fetch } = {}) {
  const { channels } = notifyChannels(env, config);
  const msg = notifyMessage(message);
  return Promise.all(channels.map(async (ch) => {
    try { await sendOne(ch, msg, fetchFn); return { channel: channelName(ch), ok: true }; }
    catch (e) { return { channel: channelName(ch), ok: false, error: scrub(e?.name === "TimeoutError" ? `no answer in ${TIMEOUT_MS / 1000} s` : e?.message ?? e, ch) }; }
  }));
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
  if (notifyOn && !notifyOn.has(status)) return false;
  return !inQuietHours(quiet, now);
}

/** The statuses that send a phone notification. */
export const NOTIFY_STATUSES = new Set(["done", "stuck", "waiting", "needs-review"]);
