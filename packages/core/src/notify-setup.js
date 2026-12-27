// `cli-baton notify setup` (D-267): pick a service, paste one thing, get a test message. No environment
// variables. What you paste goes to a file in your own config folder that only you can read (notify.js,
// notifyFile), never into a project, and is never printed or logged.
import { randomBytes } from "node:crypto";
import { channelName, findApprise, isDiscordWebhook, isHttpUrl, isSlackWebhook, saveChannel, sendNotification, telegramApi } from "./notify.js";

export const SERVICES = [
  { kind: "ntfy", name: "ntfy", note: "a free phone app; anyone who knows the topic name can read it, so no buttons there" },
  { kind: "telegram", name: "Telegram", note: "a bot of your own; it can also take Stop, Keep going and Undo from your phone" },
  { kind: "discord", name: "Discord", note: "a channel webhook" },
  { kind: "slack", name: "Slack", note: "an incoming webhook" },
  { kind: "apprise", name: "Apprise", note: "found on this computer: whatever your own Apprise setup sends to" }
];

/** The services this computer can use: Apprise only when its command is installed. */
export const servicesHere = (env = process.env) => SERVICES.filter((s) => s.kind !== "apprise" || findApprise(env));

const TG_TOKEN = /^\d+:[\w-]{20,}$/;

/** Telegram's answer to one Bot API call, or throws with a message that holds no token. */
async function telegram(env, fetchFn, token, method, query = "") {
  let res;
  try { res = await fetchFn(`${telegramApi(env)}/bot${token}/${method}${query}`, { signal: AbortSignal.timeout(15000) }); } catch (e) { throw new Error(e?.name === "TimeoutError" ? "Telegram didn't answer" : "Telegram couldn't be reached"); }
  let j = null; try { j = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401 || res.status === 404) throw new Error("Telegram doesn't know that token: copy it again from @BotFather");
  if (res.status === 409) throw new Error("this bot has a webhook set elsewhere, so cli-baton can't read its messages");
  if (!res.ok || !j?.ok) throw new Error(`Telegram answered HTTP ${res.status}`);
  return j.result;
}

/** The private chat that wrote to the bot last: { id, name }, or null. */
export async function newestChat(env, fetchFn, token) {
  const updates = await telegram(env, fetchFn, token, "getUpdates", "?limit=100&timeout=0");
  for (const u of [...(updates ?? [])].reverse()) {
    const m = u.message ?? u.edited_message;
    if (m?.chat?.type === "private" && m.chat.id != null) return { id: String(m.chat.id), name: m.chat.first_name ?? m.chat.username ?? "you" };
  }
  return null;
}

/**
 * One service, set up. `ask(question)` and `askSecret(question)` give what was typed (a secret isn't shown
 * as you type); `say` prints. Returns { ok, saved }: saved only once the test message went through, or you
 * said to keep it anyway.
 */
export async function setupService(kind, { ask, askSecret = ask, say = () => {}, confirm = async () => false, env = process.env, fetch: fetchFn = globalThis.fetch, run, project = "setup" } = {}) {
  let value;
  if (kind === "ntfy") {
    const fresh = `https://ntfy.sh/cli-baton-${randomBytes(9).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "")}`;
    const typed = (await askSecret("Paste your ntfy topic URL, or press Enter for a new topic of your own: ")).trim();
    if (typed && !isHttpUrl(typed)) return fail(say, "That isn't a topic URL: it looks like https://ntfy.sh/<topic>.");
    value = typed || fresh;
    // The one time an address is shown: you need it to subscribe, and nobody else has it.
    if (!typed) say(`In the ntfy app, subscribe to this topic (its name is the only key: keep it to yourself):\n  ${fresh}`);
  } else if (kind === "telegram") {
    say("In Telegram, talk to @BotFather, send /newbot and follow its steps. It gives you a token.");
    const token = (await askSecret("Paste the bot's token: ")).trim();
    if (!TG_TOKEN.test(token)) return fail(say, "That doesn't look like a bot token (digits, a colon, then letters).");
    let me;
    try { me = await telegram(env, fetchFn, token, "getMe"); } catch (e) { return fail(say, `${e.message}.`); }
    // The chat comes from your own message to the bot, so no id has to be looked up or typed (an idea from
    // OpenClaw's pairing: never open a bot up just to find who you are).
    let chat = null;
    for (let tries = 0; tries < 5 && !chat; tries++) {
      await ask(`Now send any message to @${me?.username ?? "your bot"} in Telegram, then press Enter here.`);
      try { chat = await newestChat(env, fetchFn, token); } catch (e) { return fail(say, `${e.message}.`); }
      if (!chat) say("No message has reached the bot yet.");
    }
    if (!chat) return fail(say, "No message reached the bot, so nothing was saved.");
    say(`Found your chat with the bot (${chat.name}). Only this chat will get messages, and only it can press buttons.`);
    value = { token, chat: chat.id };
  } else if (kind === "discord" || kind === "slack") {
    const url = (await askSecret(kind === "discord" ? "Paste the webhook URL (channel settings, Integrations, Webhooks, Copy Webhook URL): " : "Paste the incoming webhook URL (Slack app settings, Incoming Webhooks): ")).trim();
    if (!(kind === "discord" ? isDiscordWebhook(url) : isSlackWebhook(url))) return fail(say, kind === "discord" ? "That isn't a Discord webhook URL (https://discord.com/api/webhooks/…)." : "That isn't a Slack incoming webhook URL (https://hooks.slack.com/services/…).");
    value = url;
  } else if (kind === "apprise") {
    if (!findApprise(env)) return fail(say, "The apprise command isn't installed here (pip install apprise).");
    const tag = (await ask("An Apprise tag to send to, or press Enter for your untagged services: ")).trim();
    if (tag && !/^[\w,.-]{1,64}$/.test(tag)) return fail(say, "A tag is letters, digits, dots, dashes or commas.");
    value = tag ? { tag } : {};
  } else return fail(say, `cli-baton can't message ${kind}. Choose one of: ${SERVICES.map((s) => s.kind).join(", ")}.`);

  const saved = { [kind]: value };
  const [r] = await sendNotification({ project, status: "test", summary: "A test message from cli-baton notify setup. Relays will tell you here when they are done, stuck, waiting for a usage reset or need a review." }, { env: withoutChannels(env), saved, only: kind, fetch: fetchFn, ...(run ? { run } : {}) });
  const name = r?.channel ?? channelName({ kind });
  if (r?.ok) say(`✓ Sent a test message to ${name}.`);
  else if (!(await confirm(`✗ The test message to ${name} failed: ${r?.error ?? "unknown"}. Save it anyway?`))) return { ok: false, saved: false };
  saveChannel(kind, value, env);
  say(`Saved. ${name} gets relay messages from now on; \`cli-baton notify remove ${kind}\` stops them.`);
  return { ok: Boolean(r?.ok), saved: true };
}

/** The environment without its channel variables, so the test goes to what you just pasted. */
const withoutChannels = (env) => Object.fromEntries(Object.entries(env ?? {}).filter(([k]) => !/^CLI_BATON_(?:NTFY|TELEGRAM_TOKEN|TELEGRAM_CHAT|DISCORD_WEBHOOK|SLACK_WEBHOOK)$/.test(k)));

function fail(say, message) { say(message); return { ok: false, saved: false }; }
