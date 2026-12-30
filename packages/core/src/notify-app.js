// Phone messages set up from the app (D-366): `notify setup`'s own steps (notify-setup.js), asked on the page instead
// of a terminal. One setup at a time. What is typed goes straight to setupService and is never kept here, shown
// again, logged or sent back; the page gets the steps' own words, the question and whether it is a secret.
import { setupService, servicesHere } from "./notify-setup.js";
import { notifyChannels, readSavedChannels, saveChannel, channelName, sendNotification } from "./notify.js";

const IDLE_MS = 10 * 60000;

/** What is set up: [{ kind, name, from: "the app" | "the environment" | "the config", canRemove }], with no address or key. */
export function phoneChannels(env, config = null) {
  const saved = readSavedChannels(env);
  return notifyChannels(env, config ?? {}, saved).channels.map((c) => ({ kind: c.kind, name: channelName(c).replace(/ \(.*\)$/, ""), from: c.from === "your settings" ? "the app" : c.from === "environment" ? "the environment" : "the config", canRemove: c.from === "your settings" }));
}

/** The services that can be set up here, by name, with what each is. */
export const phoneServices = (env) => servicesHere(env).map((s) => ({ kind: s.kind, name: s.name, note: s.note, need: s.need, page: s.page }));

/**
 * One setup at a time: start(kind), then answer() each question until it is done. Each call resolves once the setup
 * waits for the next answer or has ended, with what the page shows: { kind, lines, ask, confirm, done, ok, saved }.
 */
export function phoneSetup({ env = process.env, fetch: fetchFn = globalThis.fetch, run, now = Date.now } = {}) {
  let cur = null;
  const view = () => cur && { kind: cur.kind, lines: [...cur.lines], ask: cur.ask ? { question: cur.ask.question, secret: cur.ask.secret, label: cur.ask.label, done: cur.ask.done, optional: cur.ask.optional } : null, confirm: cur.confirm?.question ?? null, done: cur.done, ok: cur.ok, saved: cur.saved, working: !cur.done && !cur.ask && !cur.confirm };
  const settled = () => new Promise((ok) => { if (!cur || cur.ask || cur.confirm || cur.done) return ok(view()); cur.wake = () => ok(view()); });
  const wake = () => { const w = cur?.wake; if (w) { cur.wake = null; w(); } };
  const asker = (secret) => (question, how = {}) => new Promise((resolve, reject) => {
    if (cur.cancelled) return reject(new Error("called off"));
    cur.ask = { question: String(how.text ?? question).replace(/\s*Then press Enter here\.\s*$/, ""), secret, label: how.label ?? null, done: how.done ?? null, optional: how.optional ?? null, resolve, reject };
    cur.at = now(); wake();
  });
  const api = {
    state: () => { if (cur && !cur.done && now() - cur.at > IDLE_MS) api.cancel(); return view(); },
    start(kind) {
      if (cur && !cur.done) return { ok: false, why: `Setting up ${cur.kind} isn't finished: finish it or call it off first.` };
      if (!phoneServices(env).some((s) => s.kind === kind)) return { ok: false, why: "cli-baton can't send messages there from this computer." };
      cur = { kind, lines: [phoneServices(env).find((s) => s.kind === kind).need].filter(Boolean), ask: null, confirm: null, done: false, ok: false, saved: false, at: now(), wake: null };
      const mine = cur;
      setupService(kind, { ask: asker(false), askSecret: asker(true), say: (l) => { mine.lines.push(String(l)); }, confirm: (question) => new Promise((resolve, reject) => { mine.confirm = { question, resolve, reject }; mine.at = now(); wake(); }), env, fetch: fetchFn, run, project: "setup", stopWords: "turn it off in Settings any time" })
        .then((r) => { mine.ok = Boolean(r?.ok); mine.saved = Boolean(r?.saved); }, (e) => { mine.lines.push(mine.cancelled ? "Called off. Nothing was saved." : `It stopped: ${String(e?.message ?? e).split("\n")[0]}`); })
        .finally(() => { mine.done = true; mine.ask = null; mine.confirm = null; if (cur === mine) wake(); });
      return { ok: true, wait: settled() };
    },
    /** The answer to the question asked now: text for a question, yes/no for "save anyway". */
    answer({ text, yes } = {}) {
      if (!cur || cur.done) return { ok: false, why: "Nothing is being set up." };
      if (cur.confirm) { const c = cur.confirm; cur.confirm = null; c.resolve(yes === true); }
      else if (cur.ask) { const a = cur.ask; cur.ask = null; a.resolve(typeof text === "string" ? text.slice(0, 2000) : ""); }
      else return { ok: false, why: "It isn't asking anything right now." };
      cur.at = now();
      return { ok: true, wait: settled() };
    },
    /** Calls it off: the question waiting is answered with an end, so nothing is saved. */
    cancel() {
      if (!cur || cur.done) return { ok: true, wait: Promise.resolve(view()) };
      cur.cancelled = true;
      const stop = new Error("called off");
      if (cur.confirm) { const c = cur.confirm; cur.confirm = null; c.reject(stop); }
      if (cur.ask) { const a = cur.ask; cur.ask = null; a.reject(stop); }
      return { ok: true, wait: settled() };
    },
    /** Forgets what the last setup said, once the page has shown how it ended. */
    clear() { if (cur?.done) cur = null; }
  };
  return api;
}

/** Turns off a service the app set up. */
export function removePhone(kind, env) {
  if (!Object.hasOwn(readSavedChannels(env), kind)) return { ok: false, why: "That one wasn't set up here, so it can't be turned off here." };
  saveChannel(kind, null, env);
  return { ok: true };
}

/** A test message to one service that is set up: { ok, error }. */
export async function testPhone(kind, { env, config = null, fetch: fetchFn, run } = {}) {
  const [r] = await sendNotification({ project: "cli-baton", status: "test", summary: "A test message from cli-baton. Relays tell you here when they are done, stuck, waiting for a usage reset or need a review." }, { env, config: config ?? {}, saved: readSavedChannels(env), only: kind, ...(fetchFn ? { fetch: fetchFn } : {}), ...(run ? { run } : {}) });
  return r ? { ok: Boolean(r.ok), error: r.error ?? null } : { ok: false, error: "it isn't set up" };
}
