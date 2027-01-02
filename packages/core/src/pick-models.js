// `cli-baton models` as a short numbered list (D-229): type the numbers in the order you want.
// OpenCode runs any provider's models, so each model picked there is an agent of its own in the
// order, called by the model's name. The ones offered are those you have used in OpenCode; any
// other is found by typing part of its name.
import { opencodeBin, OPENCODE_MODEL_ID } from "./adapters/opencode.js";
import { readModelOrder, writeModelOrder } from "./model-order.js";
import { continuationTargets } from "./continue.js";
import { openCodeModelsUsed } from "./opencode-db.js";
import { runProcess } from "./process.js";
import { classifyText } from "./errors.js";
import { firstRunLines } from "./first-run.js";

const AGENTS = { claude: "Claude Code", codex: "Codex", "gemini-cli": "Gemini CLI", agy: "Antigravity", opencode: "OpenCode", pi: "Pi" };
const agentName = (adapter) => AGENTS[adapter] ?? adapter;

/** One line's worth of an agent: "Claude Code (opus)", "OpenCode (deepseek/deepseek-v4-pro)". */
export const describe = (t) => `${agentName(t.adapter)}${t.model ? ` (${t.model})` : ""}`;

/** The name an OpenCode model gets in the order: the model's own, or with its provider if that is taken. */
export function idFor(model, taken) {
  const clean = (s) => s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const short = clean(model.split("/").at(-1));
  return taken.has(short) ? clean(model) : short;
}

/**
 * What can do the work: `order` (used now, in this order), `more` (yours to add: OpenCode models, Pi,
 * and what you left out) and `checkOnly` (agents that can't edit here, so they only check work).
 */
export async function choices(gw) {
  const saved = readModelOrder(gw) ?? { order: [], skip: [], opencode: {} };
  const targets = gw.config.targets;
  const status = new Map(gw.status().targets.map((s) => [s.target, s]));
  const works = (id) => Boolean(status.get(id)?.capabilities?.agentMode);
  const entry = (id, extra = {}) => ({ id, adapter: targets[id].adapter, model: targets[id].model ?? null, ...extra });
  const ready = continuationTargets(gw, null);
  // An agent at its limit keeps its place in the list: it is back when the limit resets.
  const resting = Object.keys(targets).filter((id) => !ready.includes(id) && works(id) && status.get(id).state !== "ready" && !saved.skip.includes(id) && (saved.order.includes(id) || !targets[id].tags?.includes("experimental")));
  const order = [...ready, ...resting].map((id) => entry(id, status.get(id).state === "cooling" ? { note: "at its limit now" } : {}));
  const inOrder = new Set(order.map((e) => e.id));
  // Only OpenCode's suggestions are cut (the 12 used most lately): every agent that is there is listed.
  const more = [];
  const picked = new Set(Object.values(saved.opencode));
  if (targets.opencode) for (const u of (await openCodeModelsUsed(gw.env)).filter((u) => !picked.has(u.model)).slice(0, 12)) more.push({ id: null, adapter: "opencode", model: u.model, note: `you used it on ${new Date(u.at).toLocaleDateString()}` });
  for (const id of Object.keys(targets)) if (!inOrder.has(id) && works(id) && id !== "opencode") more.push(entry(id, saved.skip.includes(id) ? { note: "you left it out" } : status.get(id)?.code === "AUTH_REQUIRED" ? { note: "not signed in" } : {}));
  return { yours: saved.order.length > 0, order, more, checkOnly: Object.keys(targets).filter((id) => !works(id)).map((id) => entry(id)) };
}

/** Every model OpenCode lists ("provider/model"), or [] without OpenCode. */
export async function openCodeModels(gw) {
  const bin = opencodeBin(gw.env);
  if (!bin) return [];
  const r = await runProcess({ bin, args: ["models"], env: gw.env, cwd: gw.workDir, timeoutMs: 30000 }).catch(() => null);
  return (r?.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => OPENCODE_MODEL_ID.test(l));
}

/**
 * The entries a typed name can mean: an exact name first, else every one that contains it. What
 * cli-baton already has comes before OpenCode's full list.
 */
export async function find(gw, name, list, models = () => openCodeModels(gw)) {
  const q = name.toLowerCase();
  const names = (e) => [e.id, e.model, e.model?.split("/").at(-1)].filter(Boolean).map((s) => s.toLowerCase());
  const exact = list.filter((e) => names(e).includes(q));
  if (exact.length) return exact.slice(0, 1);
  const part = list.filter((e) => names(e).some((s) => s.includes(q)) || agentName(e.adapter).toLowerCase().includes(q));
  if (part.length) return part;
  const all = await models();
  const same = all.filter((m) => m.toLowerCase() === q || m.toLowerCase().split("/").at(-1) === q);
  return (same.length ? same : all.filter((m) => m.toLowerCase().includes(q))).map((model) => ({ id: null, adapter: "opencode", model }));
}

/** Saves the picked entries as the order (OpenCode models get their name here). Returns the ids. */
export function save(gw, entries, { skip } = {}) {
  const prev = readModelOrder(gw) ?? { order: [], skip: [], opencode: {} };
  const opencode = {};
  const taken = new Set(Object.keys(gw.config.targets).filter((id) => !(id in prev.opencode)));
  const order = [];
  for (const e of entries) {
    const kept = Object.entries(prev.opencode).find(([id, m]) => id === e.id || (!e.id && m === e.model))?.[0];
    const id = kept ?? e.id ?? idFor(e.model, taken);
    if (order.includes(id)) continue;
    // Every OpenCode model but its own default keeps its name with it, also one taken out and added again.
    if (kept || !e.id || (e.adapter === "opencode" && id !== "opencode" && e.model)) opencode[id] = e.model;
    taken.add(id);
    order.push(id);
  }
  const left = skip ?? prev.skip;
  writeModelOrder(gw, { order, skip: left.filter((id) => !order.includes(id)), opencode });
  return order;
}

/**
 * The picks without the OpenCode models that don't answer. Those you have used, or picked before, are
 * taken as working; any other is asked one short question first.
 */
export async function keepAnswering(gw, entries, { say, adapter = gw.adapters.get("opencode") } = {}) {
  const used = new Set((await openCodeModelsUsed(gw.env)).map((u) => u.model));
  const out = [];
  for (const e of entries) {
    if (e.adapter !== "opencode" || e.id || used.has(e.model)) { out.push(e); continue; }
    say(`Checking that ${e.model} answers…`);
    const ctx = gw.baseCtx(AbortSignal.timeout(60000), 60000);
    try {
      await adapter.invoke({ prompt: "Reply with the word ready.", mode: "prompt", target: { model: e.model } }, ctx);
      out.push(e);
    } catch (err) {
      const why = gw.redact(String(err.message)).replace(/^opencode: /, "").split("\n")[0].slice(0, 200);
      say(`✗ Left out: ${e.model} doesn't work in your OpenCode: ${why}${classifyText(err.message).code === "AUTH_REQUIRED" ? "\n  `opencode auth login` sets up its provider." : ""}`);
    } finally { ctx.cleanup?.(); }
  }
  return out;
}

/** What the user should know about a pick before leaving it alone with their project. */
// OpenCode's own models that are known to cost nothing. OpenCode Zen sells the others, so those get the warning too.
export const FREE_OPENCODE = new Set(["opencode/big-pickle"]);
const free = (model) => FREE_OPENCODE.has(model) || /^opencode\/[\w.-]+-free$/.test(model ?? "");

export function warnings(entries) {
  const out = [];
  const oc = entries.filter((e) => e.adapter === "opencode" && !free(e.model));
  if (oc.length) out.push(`${oc.map((e) => e.model ?? "OpenCode").join(", ")} runs on your own account in OpenCode: it can cost money, also while you're away.`);
  if (entries.some((e) => e.adapter === "pi")) out.push("Pi never asks before it runs a command, also while you're away.");
  return out;
}

/** The list as text, numbered from 1 across `order` and `more`. */
export function listText({ order, more, checkOnly, yours = false }) {
  const wide = Math.max(...[...order, ...more].map((e) => agentName(e.adapter).length), 6) + 2;
  const row = (e, i) => `  ${String(i + 1).padStart(2)}  ${agentName(e.adapter).padEnd(wide)}${e.model ?? "its own default model"}${e.note ? `  (${e.note})` : ""}`;
  const out = ["Who does the work, first to last:", ...(order.length ? order.map(row) : ["  nobody yet", ...firstRunLines([])])];
  // Without an order of your own the first one isn't always first (D-299).
  if (order.length > 1 && !yours) out.push("", "A relay may start with another of these: the one that did best on that kind of task here, or now and then", "one it wants to compare. An order you pick yourself is always kept.");
  if (more.length) out.push("", "Not used unless you add them:", ...more.map((e, i) => row(e, order.length + i)));
  if (checkOnly.length) out.push("", `Only used to check work: ${checkOnly.map((e) => e.id).join(", ")}`);
  return out.join("\n");
}

/**
 * Asks for the order until the answer is clear. `ask(question)` gives a line, `say` prints.
 * @returns {Promise<object[]|null>} the picked entries, or null to keep things as they are
 */
export async function pick(gw, { ask, say, models }) {
  const c = await choices(gw);
  const list = [...c.order, ...c.more];
  say(`${listText(c)}\n\nType the numbers in the order you want, for example: 1 3 2\nAny other OpenCode model: type part of its name. Enter keeps it as it is.`);
  for (let tries = 0; tries < 8; tries++) {
    const words = (await ask("> ")).split(/[\s,]+/).filter(Boolean);
    if (!words.length) return null;
    const picked = [];
    let again = false;
    for (const w of words) {
      if (/^\d+$/.test(w)) {
        const e = list[Number(w) - 1];
        if (!e) { say(`There is no ${w} in the list.`); again = true; } else picked.push(e);
        continue;
      }
      const hits = await find(gw, w, list, models);
      if (hits.length === 1) { picked.push(hits[0]); continue; }
      again = true;
      if (!hits.length) { say(`Nothing called "${w}" here or in OpenCode.`); continue; }
      const shown = hits.slice(0, 15);
      for (const h of shown) if (!list.includes(h)) list.push(h);
      say(`"${w}" can be:\n${shown.map((h) => `  ${String(list.indexOf(h) + 1).padStart(2)}  ${describe(h)}`).join("\n")}${hits.length > 15 ? `\n  … and ${hits.length - 15} more: type more of the name` : ""}`);
    }
    if (!again) return picked;
    say("Type the whole order again, with the numbers above.");
  }
  return null;
}
