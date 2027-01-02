// The app's Agents page (D-399): who finishes your tasks, first to last, as `cli-baton models` has it and in the
// same file (model-order.json), so the app and the terminal always agree. The page calls these; the logic is
// pick-models.js's. Each agent says what it does here and whether cli-baton notices its limit by itself.
import { choices, find, save, keepAnswering, warnings, describe } from "./pick-models.js";
import { OPENCODE_MODEL_ID } from "./adapters/opencode.js";
import { readModelOrder } from "./model-order.js";

const NAMES = { claude: "Claude Code", codex: "Codex", "gemini-cli": "Gemini CLI", agy: "Antigravity", opencode: "OpenCode", pi: "Pi" };

// Whether cli-baton notices by itself when you hit an agent's limit: it reads Claude Code's, Codex's and
// Antigravity's own files for it. OpenCode and Pi: not yet. Gemini CLI writes nothing about a limit in its files.
const NOTICED = { claude: "noticed", codex: "noticed", agy: "noticed", opencode: "not-yet", pi: "not-yet", "gemini-cli": "never" };
const LIMIT_LINE = {
  noticed: "When you hit its limit, cli-baton notices by itself.",
  "not-yet": "cli-baton doesn't notice its limit by itself yet. A task it stopped: Finish it yourself.",
  never: "It writes nothing about its limit, so cli-baton can't notice it. A task it stopped: Finish it yourself (cli-baton continue)."
};
const DOES_LINE = { finishes: "Finishes tasks", checks: "Only checks finished work", unused: "Not used yet" };

/** How the page names an entry that isn't an agent yet: an OpenCode model by "opencode:" and its name. */
const refOf = (e) => e.id ?? `opencode:${e.model}`;

function row(e, does) {
  const limit = NOTICED[e.adapter] ?? "not-yet";
  return {
    ref: refOf(e), id: e.id ?? null, adapter: e.adapter, agent: NAMES[e.adapter] ?? e.adapter, model: e.model ?? null, name: describe(e),
    does, doesLine: DOES_LINE[does], limit, limitLine: LIMIT_LINE[limit], note: e.note ?? null,
    // Said before one is added: it runs on the person's own key, or never asks before a command.
    warning: does === "unused" ? warnings([e])[0] ?? null : null
  };
}

/**
 * The page's list: `order` (finishes tasks, first to last), `more` (not used yet, with what adds it: the OpenCode
 * models used lately first, Pi, and what was left out) and `checkOnly` (only checks finished work, such as an
 * API key). `yours`: an order was chosen (else cli-baton may start with another one that did better).
 */
export async function agentsOrder(gw) {
  const c = await choices(gw);
  return { yours: c.yours, order: c.order.map((e) => row(e, "finishes")), more: c.more.map((e) => row(e, "unused")), checkOnly: c.checkOnly.map((e) => row(e, "checks")) };
}

/** Another OpenCode model by part of its name (at most 15), or an agent already here that fits it. */
export async function findAgents(gw, q, { models } = {}) {
  const text = String(q ?? "").trim().slice(0, 100);
  if (!text) return [];
  const c = await choices(gw);
  const hits = await find(gw, text, [...c.order, ...c.more], models);
  const inOrder = new Set(c.order.map((e) => e.id));
  return hits.slice(0, 15).map((e) => row(e, e.id && inOrder.has(e.id) ? "finishes" : "unused"));
}

/**
 * Saves the order the page sends: `order`, refs from the list (or a found OpenCode model as "opencode:<model>"),
 * first to last; `skip`, refs left out. A model never used in OpenCode is asked the one short question
 * `keepAnswering` asks first; one that doesn't answer is left out, with what came back in `said`. A ref that isn't
 * an agent here is refused, and then nothing changes.
 */
export async function saveAgentsOrder(gw, { order = [], skip = [] } = {}, { adapter, models } = {}) {
  if (!Array.isArray(order) || !Array.isArray(skip) || order.length > 50 || skip.length > 50) return { ok: false, why: "The list didn't come through whole. Nothing was changed." };
  const c = await choices(gw);
  const known = new Map([...c.order, ...c.more, ...c.checkOnly].map((e) => [refOf(e), e]));
  const entries = [];
  for (const ref of order) {
    if (typeof ref !== "string") return { ok: false, why: "The list didn't come through whole. Nothing was changed." };
    if (known.has(ref)) { entries.push(known.get(ref)); continue; }
    const model = ref.startsWith("opencode:") ? ref.slice(9) : null;
    if (model && gw.config.targets.opencode && OPENCODE_MODEL_ID.test(model) && model.length <= 200) { entries.push({ id: null, adapter: "opencode", model }); continue; }
    return { ok: false, why: `${model ?? ref} isn't an agent on this computer. Nothing was changed.` };
  }
  if (entries.some((e) => c.checkOnly.some((x) => x.id === e.id))) return { ok: false, why: "An agent that only checks finished work can't finish tasks. Nothing was changed." };
  if (!entries.length) return { ok: false, why: "Keep at least one agent to finish your tasks. Nothing was changed." };
  const said = [];
  const kept = await keepAnswering(gw, entries, { say: (t) => said.push(String(t).replace(/^✗ /, "")), ...(adapter ? { adapter } : {}) });
  if (!kept.length) return { ok: false, why: "None of them answered, so nothing was changed.", said };
  const left = skip.filter((r) => typeof r === "string" && known.has(r) && known.get(r).id).map((r) => known.get(r).id);
  save(gw, kept, { skip: left });
  // The dashboard keeps running: an OpenCode model added here is an agent of its own from now on, as it is in a
  // cli-baton started after it (OpenCode's detection reads the same file).
  const base = gw.config.targets.opencode;
  if (base) for (const [id, model] of Object.entries(readModelOrder(gw)?.opencode ?? {})) if (!gw.config.targets[id]) gw.config.targets[id] = { ...base, id, model };
  return { ok: true, said, ...(await agentsOrder(gw)) };
}
