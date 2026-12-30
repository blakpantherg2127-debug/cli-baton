// `cli-baton notify setup` (D-267): pick a service, paste one thing, get a test message. No environment
// variables. What you paste goes to a file in your own config folder that only you can read (notify.js,
// notifyFile), never into a project, and is never printed or logged.
import { randomBytes, randomInt } from "node:crypto";
import { Writable } from "node:stream";
import { channelName, findApprise, isDiscordWebhook, isHttpUrl, isSlackWebhook, saveChannel, sendNotification, telegramApi } from "./notify.js";

export const SERVICES = [
  // `need` is what someone who has never done it needs, and how long it takes; `page` the service's own help page.
  { kind: "ntfy", name: "ntfy", note: "a free phone app; anyone who knows the topic name can read it, so no buttons there", need: "You need the free ntfy app on your phone. It takes about a minute: cli-baton makes a topic, and you subscribe to it in the app.", page: "https://docs.ntfy.sh/subscribe/phone/" },
  { kind: "telegram", name: "Telegram", note: "a bot of your own; it can also take Stop, Keep going and Undo from your phone", need: "You need Telegram on your phone. It takes about 3 minutes: you make a bot of your own with @BotFather, paste the token it gives you here, then send the bot a number.", page: "https://core.telegram.org/bots/tutorial" },
  { kind: "discord", name: "Discord", note: "a channel webhook", need: "You need a Discord server where you can manage a channel. It takes about 2 minutes: in the channel's settings, make a webhook and copy its address here.", page: "https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks" },
  { kind: "slack", name: "Slack", note: "an incoming webhook", need: "You need a Slack workspace where you can add apps. It takes about 3 minutes: make an incoming webhook for a channel and copy its address here.", page: "https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/" },
  { kind: "apprise", name: "Apprise", note: "found on this computer: whatever your own Apprise setup sends to", need: "Apprise is already on this computer. It takes about a minute: say where it should send, as you would to Apprise itself.", page: null }
];

/** The services this computer can use: Apprise only when its command is installed. */
export const servicesHere = (env = process.env) => SERVICES.filter((s) => s.kind !== "apprise" || findApprise(env));

const TG_TOKEN = /^\d+:[\w-]{20,}$/;

/** Telegram's answer to one Bot API call, or throws with a message that holds no token. */
async function telegram(env, fetchFn, token, method, query = "") {
  let res;
  for (let tries = 1; !res; tries++) {
    try { res = await fetchFn(`${telegramApi(env)}/bot${token}/${method}${query}`, { signal: AbortSignal.timeout(15000) }); } catch (e) {
      // One dropped connection isn't the end of a setup you are in the middle of (D-283).
      if (tries < 3 && e?.name !== "TimeoutError") { await new Promise((r) => setTimeout(r, 1000)); continue; }
      throw new Error(e?.name === "TimeoutError" ? "Telegram didn't answer" : "Telegram couldn't be reached"); }
  }
  let j = null; try { j = await res.json(); } catch { /* not JSON */ }
  if (res.status === 401 || res.status === 404) throw new Error("Telegram doesn't know that token: copy it again from @BotFather");
  if (res.status === 409) throw new Error("something else is reading this bot's messages (a webhook, or a cli-baton watcher with a button waiting: stop it for a minute), so cli-baton can't");
  if (!res.ok || !j?.ok) throw new Error(`Telegram answered HTTP ${res.status}`);
  return j.result;
}

// Telegram keeps the last filter it was given, and the watcher asks for button presses only (D-268), so
// messages are always asked for by name.
const messages = (waitS) => `?limit=100&timeout=${waitS}&allowed_updates=${encodeURIComponent('["message"]')}`;

/** The private chat that sent the bot `code`: { id, name }, or null. Anyone may write to a bot; only you know the code. */
export async function chatThatSent(code, env, fetchFn, token) {
  const updates = await telegram(env, fetchFn, token, "getUpdates", messages(10));
  for (const u of [...(updates ?? [])].reverse()) {
    const m = u.message;
    if (m?.chat?.type === "private" && m.chat.id != null && String(m.text ?? "").trim() === code) return { id: String(m.chat.id), name: String(m.chat.first_name ?? m.chat.username ?? "you").replace(/[\x00-\x1f\x7f-\x9f]/g, "").slice(0, 60) };
  }
  return null;
}

/**
 * Questions on a terminal: { ask, askSecret, close }. What is typed after askSecret isn't shown, however
 * long it is: readline's own echo goes nowhere until the answer is in.
 */
export async function terminalAsker({ input = process.stdin, output = process.stdout } = {}) {
  const { createInterface } = await import("node:readline/promises");
  let hidden = false;
  const through = new Writable({ write(chunk, enc, done) { if (!hidden) output.write(chunk); done(); } });
  Object.defineProperty(through, "columns", { get: () => output.columns });
  const rl = createInterface({ input, output: through, terminal: true });
  return {
    ask: (q) => rl.question(q),
    askSecret: async (q) => { output.write(`(what you paste won't show) ${q}`); hidden = true; try { return await rl.question(""); } finally { hidden = false; output.write("\n"); } },
    close: () => rl.close()
  };
}

/**
 * One service, set up. `ask(question, how)` and `askSecret(question, how)` give what was typed (a secret isn't shown
 * as you type); `say` prints. `how` is for a screen instead of a terminal (D-366): `done` names a button that answers
 * with nothing (the terminal's Enter) and `text` is the question without "press Enter"; `label` names the field;
 * `optional` says what leaving it empty does. Returns { ok, saved }: saved only once the test message went through, or you
 * said to keep it anyway.
 */
export async function setupService(kind, { ask, askSecret = ask, say = () => {}, confirm = async () => false, env = process.env, fetch: fetchFn = globalThis.fetch, run, project = "setup", stopWords = `\`cli-baton notify remove ${kind}\` stops them` } = {}) {
  let value;
  if (kind === "ntfy") {
    const fresh = `https://ntfy.sh/cli-baton-${randomBytes(9).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "")}`;
    const typed = (await askSecret("Paste your ntfy topic URL, or press Enter for a new topic of your own: ", { optional: "a new topic of your own", label: "Your topic's address", text: "Have a topic already? Paste its address. If not, press Next and cli-baton makes one." })).trim();
    if (typed && !isHttpUrl(typed)) return fail(say, "That isn't a topic URL: it looks like https://ntfy.sh/<topic>.");
    value = typed || fresh;
    // The one time an address is shown: you need it to subscribe, and nobody else has it.
    if (!typed) say(`In the ntfy app, subscribe to this topic (its name is the only key: keep it to yourself):\n  ${fresh}`);
  } else if (kind === "telegram") {
    say("In Telegram, talk to @BotFather, send /newbot and follow its steps. It gives you a token.");
    const token = (await askSecret("Paste the bot's token: ", { label: "The bot's token" })).trim();
    if (!TG_TOKEN.test(token)) return fail(say, "That doesn't look like a bot token (digits, a colon, then letters).");
    let me;
    try { me = await telegram(env, fetchFn, token, "getMe"); } catch (e) { return fail(say, `${e.message}.`); }
    // The chat comes from your own message to the bot, so no id has to be looked up or typed (an idea from
    // OpenClaw's pairing: never open a bot up just to find who you are). It must hold the number shown here:
    // this chat may press Stop and Undo later, and anyone can write to a bot.
    const code = String(randomInt(100000, 1000000));
    let chat = null;
    try { await telegram(env, fetchFn, token, "getUpdates", messages(0)); } catch (e) { return fail(say, `${e.message}.`); }
    for (let tries = 0; tries < 5 && !chat; tries++) {
      await ask(`Now send this number to @${me?.username ?? "your bot"} in Telegram: ${code}\nThen press Enter here. `, { done: `I sent ${code}`, text: `Now send this number to @${me?.username ?? "your bot"} in Telegram: ${code}` });
      try { chat = await chatThatSent(code, env, fetchFn, token); } catch (e) { return fail(say, `${e.message}.`); }
      if (!chat) say("That number hasn't reached the bot yet.");
    }
    if (!chat) return fail(say, "The number didn't reach the bot, so nothing was saved.");
    say(`Found your chat with the bot (${chat.name}). Only this chat will get messages, and only it can press buttons.`);
    value = { token, chat: chat.id };
  } else if (kind === "discord" || kind === "slack") {
    const url = (await askSecret(kind === "discord" ? "Paste the webhook URL (channel settings, Integrations, Webhooks, Copy Webhook URL): " : "Paste the incoming webhook URL (Slack app settings, Incoming Webhooks): ", { label: "The webhook URL" })).trim();
    if (!(kind === "discord" ? isDiscordWebhook(url) : isSlackWebhook(url))) return fail(say, kind === "discord" ? "That isn't a Discord webhook URL (https://discord.com/api/webhooks/…)." : "That isn't a Slack incoming webhook URL (https://hooks.slack.com/services/…).");
    value = url;
  } else if (kind === "apprise") {
    if (!findApprise(env)) return fail(say, "The apprise command isn't installed here (pip install apprise).");
    const tag = (await ask("An Apprise tag to send to, or press Enter for your untagged services: ")).trim();
    if (tag && !/^[\w,.-]{1,64}$/.test(tag)) return fail(say, "A tag is letters, digits, dots, dashes or commas.");
    value = tag ? { tag } : {};
  } else return fail(say, `cli-baton can't message ${kind}. Choose one of: ${SERVICES.map((s) => s.kind).join(", ")}.`);

  const saved = { [kind]: value };
  const [r] = await sendNotification({ project, status: "test", summary: "A test message from cli-baton: you hear here when a task is done, stuck or needs you." }, { env: withoutChannels(env), saved, only: kind, fetch: fetchFn, ...(run ? { run } : {}) });
  const name = r?.channel ?? channelName({ kind });
  if (r?.ok) say(`✓ Sent a test message to ${name}.`);
  else if (!(await confirm(`✗ The test message to ${name} failed: ${r?.error ?? "unknown"}. Save it anyway?`))) return { ok: false, saved: false };
  saveChannel(kind, value, env);
  say(`Saved. ${name} gets messages from cli-baton from now on; ${stopWords}.`);
  return { ok: Boolean(r?.ok), saved: true };
}

/** The environment without its channel variables, so the test goes to what you just pasted. */
const withoutChannels = (env) => Object.fromEntries(Object.entries(env ?? {}).filter(([k]) => !/^CLI_BATON_(?:NTFY|TELEGRAM_TOKEN|TELEGRAM_CHAT|DISCORD_WEBHOOK|SLACK_WEBHOOK)$/.test(k)));

function fail(say, message) { say(message); return { ok: false, saved: false }; }
