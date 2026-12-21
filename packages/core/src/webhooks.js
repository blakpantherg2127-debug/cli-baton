// Webhooks for relay events (D-187): `cli-baton events --webhook <url>` saves a URL; every event
// is then POSTed to it as JSON, signed so the receiver can tell it came from this machine.
//   X-Cli-Baton-Event:     the event's kind
//   X-Cli-Baton-Delivery:  the event's id
//   X-Cli-Baton-Timestamp: seconds since 1970, also signed (a receiver can refuse old deliveries)
//   X-Cli-Baton-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>" with the webhook's secret>
// The secret is shown once, when the webhook is added, and kept owner-only in the shared state
// folder (webhooks.json), since signing needs it. HTTPS only; plain http only to this machine.
// A delivery is tried 3 times with backoff, never holds up a relay, and is then dropped with a note.
import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const TRIES = 3;
export const BACKOFF_MS = [1000, 4000]; // waits before the 2nd and the 3rd try
const TIMEOUT_MS = 10000;
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const hooksFile = (dir) => (dir ? join(dir, "webhooks.json") : null);

/** Why a URL can't be a webhook, or null. HTTPS anywhere; http only to localhost. No credentials in it. */
export function webhookUrlProblem(url) {
  let u;
  try { u = new URL(String(url)); } catch { return "not a URL"; }
  if (u.username || u.password) return "a webhook URL can't carry a user name or password";
  if (u.protocol === "https:") return null;
  if (u.protocol === "http:" && LOCAL.has(u.hostname)) return null;
  return u.protocol === "http:" ? "webhooks need https (plain http only to localhost)" : `webhooks need https, not ${u.protocol.replace(":", "")}`;
}

export function readHooks(dir) {
  try { return JSON.parse(readFileSync(hooksFile(dir), "utf8")).hooks ?? []; } catch { return []; }
}

function writeHooks(dir, hooks) {
  mkdirSync(dir, { recursive: true });
  const f = hooksFile(dir);
  writeFileSync(f, JSON.stringify({ hooks }, null, 2), { mode: 0o600 });
  try { chmodSync(f, 0o600); } catch { /* Windows: the folder's permissions apply */ }
}

/** Saves a webhook (a new secret if it was there already). Returns { url, secret }: show the secret once. */
export function addWebhook(dir, url) {
  const problem = webhookUrlProblem(url);
  if (problem) throw new Error(problem);
  const secret = randomBytes(32).toString("hex");
  writeHooks(dir, [...readHooks(dir).filter((h) => h.url !== url), { url, secret, createdAt: Date.now() }]);
  return { url, secret };
}

export function removeWebhook(dir, url) {
  const hooks = readHooks(dir);
  const left = hooks.filter((h) => h.url !== url);
  if (left.length !== hooks.length) writeHooks(dir, left);
  return left.length !== hooks.length;
}

/** The webhooks, without their secrets, for showing. */
export function listWebhooks(dir) { return readHooks(dir).map(({ secret, ...h }) => h); }

/** The signature header's value for a body sent at `ts` (seconds). */
export function signature(secret, ts, body) { return `sha256=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`; }

/** Where a webhook URL goes, for a note: its origin only (a path can hold a token). */
const where = (url) => { try { return new URL(url).origin; } catch { return "a webhook"; } };

/**
 * Sends events to the saved webhooks in the background. `send(event)` returns at once; `drain(ms)`
 * waits for what is in flight, at most `ms`. Notes (a dropped delivery) go to `onNote`.
 */
const everywhere = new Set(); // every delivery in flight in this process, for drainWebhooks()

/** Waits for every webhook delivery in flight in this process, at most `ms` (before the process exits). */
export async function drainWebhooks(ms = 5000) {
  if (!everywhere.size) return;
  await Promise.race([Promise.allSettled([...everywhere]), new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); })]);
}

export function createWebhookSender({ dir, fetch: fetchFn = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onNote = () => {}, now = () => Date.now() } = {}) {
  const inflight = new Set();
  const deliverOne = async (hook, ev) => {
    const body = JSON.stringify(ev);
    let tries = 0, why = "";
    for (let i = 0; i < TRIES; i++) {
      if (i) await sleep(BACKOFF_MS[i - 1] ?? BACKOFF_MS.at(-1));
      const ts = Math.floor(now() / 1000);
      tries++;
      try {
        const res = await fetchFn(hook.url, { method: "POST", body, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error", headers: { "content-type": "application/json", "user-agent": "cli-baton-webhook", "x-cli-baton-event": ev.type, "x-cli-baton-delivery": ev.id, "x-cli-baton-timestamp": String(ts), "x-cli-baton-signature": signature(hook.secret, ts, body) } });
        if (res?.ok) return true;
        why = `HTTP ${res?.status ?? "?"}`;
        if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) break; // refused: trying again won't help
      } catch (e) { why = e?.name === "TimeoutError" ? "timed out" : "no connection"; /* try again */ }
    }
    onNote(`note: the ${ev.type} event wasn't delivered to the webhook at ${where(hook.url)} (${why}, ${tries} ${tries === 1 ? "try" : "tries"}); it was dropped (the relay goes on)`);
    return false;
  };
  return {
    send(ev) {
      for (const hook of readHooks(dir)) {
        const p = deliverOne(hook, ev).catch(() => false).finally(() => { inflight.delete(p); everywhere.delete(p); });
        inflight.add(p); everywhere.add(p);
      }
    },
    pending: () => inflight.size,
    async drain(ms = 5000) {
      if (!inflight.size) return;
      await Promise.race([Promise.allSettled([...inflight]), new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); })]);
    }
  };
}

/**
 * Sends one signed sample event to a saved webhook, once, and waits for the answer: for checking a
 * receiver. Returns { ok, status?, error?, event }. A URL that isn't saved has no secret to sign with.
 */
export async function sendTestEvent(dir, url, { fetch: fetchFn = globalThis.fetch, now = () => Date.now(), timeoutMs = 10000 } = {}) {
  const hook = readHooks(dir).find((h) => h.url === url);
  if (!hook) return { ok: false, error: `${url} isn't a saved webhook; add it first with \`cli-baton events --webhook ${url}\`` };
  const { makeEvent } = await import("./events.js");
  const event = makeEvent("done", { relay: "test", project: "cli-baton-test", verified: true, turns: 1 }, now());
  const body = JSON.stringify(event);
  const ts = Math.floor(now() / 1000);
  try {
    const res = await fetchFn(hook.url, { method: "POST", body, signal: AbortSignal.timeout(timeoutMs), redirect: "error", headers: { "content-type": "application/json", "user-agent": "cli-baton-webhook", "x-cli-baton-event": event.type, "x-cli-baton-delivery": event.id, "x-cli-baton-timestamp": String(ts), "x-cli-baton-signature": signature(hook.secret, ts, body), "x-cli-baton-test": "1" } });
    return res?.ok ? { ok: true, status: res.status, event } : { ok: false, status: res?.status, error: `the receiver answered HTTP ${res?.status ?? "?"}`, event };
  } catch (e) {
    return { ok: false, error: e?.name === "TimeoutError" ? `no answer in ${Math.round(timeoutMs / 1000)} seconds` : `no connection (${String(e?.cause?.code ?? e?.message ?? e).slice(0, 80)})`, event };
  }
}
