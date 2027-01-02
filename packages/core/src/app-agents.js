// The app's Agents page (D-399): who finishes your tasks, first to last, as `cli-baton models` has it and in the
// same file (model-order.json), so the app and the terminal always agree. The page calls these; the logic is
// pick-models.js's. Each agent says what it does here and whether cli-baton notices its limit by itself.
import { choices, find, save, keepAnswering, warnings, describe } from "./pick-models.js";
import { OPENCODE_MODEL_ID } from "./adapters/opencode.js";
import { readModelOrder, modelOrderStamp } from "./model-order.js";
import { openCodeModelsUsed } from "./opencode-db.js";

const NAMES = {
  claude: "Claude Code", codex: "Codex", "gemini-cli": "Gemini CLI", agy: "Antigravity", opencode: "OpenCode", pi: "Pi",
  "gemini-api": "Gemini (API key)", deepseek: "DeepSeek (API key)", "openai-compatible": "OpenAI (API key)", ollama: "Ollama", acp: "ACP agent"
};
const AGENT_CLI = new Set(["claude", "codex", "gemini-cli", "agy", "opencode", "pi"]);

// Whether cli-baton notices by itself when you hit an agent's limit, and what to do with a task it stopped. It reads
// Claude Code's, Codex's and Antigravity's own files for it. OpenCode and Pi: not yet. Gemini CLI writes nothing
// about a limit in its files, and cli-baton can't pick up its sessions yet.
const NOTICED = { claude: "noticed", codex: "noticed", agy: "noticed", opencode: "not-yet", pi: "not-yet", "gemini-cli": "never" };
const SEEN = "When you hit its limit, cli-baton notices by itself.";
const LIMIT_LINE = {
  claude: SEEN, codex: SEEN, agy: SEEN,
  opencode: "cli-baton doesn't notice its limit by itself yet. To finish a task it stopped: cli-baton continue.",
  pi: "cli-baton doesn't notice its limit by itself yet. To finish a task it stopped: cli-baton continue --from pi.",
  "gemini-cli": "It writes nothing about its limit, and cli-baton can't pick up its sessions yet: give a task it stopped to another agent."
};
const DOES_LINE = { finishes: "Finishes tasks", checks: "Only checks finished work", unused: "Not used yet" };
const MAX_NEW = 3;

/** How the page names an entry that isn't an agent yet: an OpenCode model by "opencode:" and its name. */
const refOf = (e) => e.id ?? `opencode:${e.model}`;

function row(e, does, used) {
  const checks = does === "checks";
  const name = AGENT_CLI.has(e.adapter) || !NAMES[e.adapter] ? describe(e) : `${NAMES[e.adapter]}${e.model ? ` (${e.model})` : ""}`;
  const asks = does === "unused" && e.adapter === "opencode" && !e.id && !used.has(e.model);
  return {
    ref: refOf(e), id: e.id ?? null, adapter: e.adapter, agent: NAMES[e.adapter] ?? e.adapter, model: e.model ?? null, name,
    does, doesLine: DOES_LINE[does],
    limit: checks ? null : NOTICED[e.adapter] ?? "not-yet", limitLine: checks ? null : LIMIT_LINE[e.adapter] ?? LIMIT_LINE.opencode,
    note: e.note ?? null,
    // Said before one is added: it runs on the person's own key, or never asks before a command; and a model never
    // used in OpenCode is asked one short question on that account first.
    warning: does === "unused" ? warnings([e])[0] ?? null : null,
    asks: asks ? "Adding it asks it one short question first, on your account in OpenCode." : null
  };
}

/**
 * The dashboard keeps running while `cli-baton models` and the app change the order: the live OpenCode agents are
 * brought in line with model-order.json at the start of every call and after a save (OpenCode's detection, in a
 * cli-baton started after it, reads the same file).
 */
export function syncTargets(gw) {
  const base = gw.config.targets.opencode;
  if (!base) return;
  const picked = readModelOrder(gw)?.opencode ?? {};
  for (const [id, t] of Object.entries(gw.config.targets)) if (t.adapter === "opencode" && id !== "opencode" && picked[id] !== t.model) delete gw.config.targets[id];
  for (const [id, model] of Object.entries(picked)) if (id !== "opencode" && !gw.config.targets[id]) gw.config.targets[id] = { ...base, id, model };
}

const usedModels = async (gw) => new Set((await openCodeModelsUsed(gw.env)).map((u) => u.model));

/**
 * The page's list: `order` (finishes tasks, first to last), `more` (not used yet, with what adds it: the OpenCode
 * models used lately first, Pi, and what was left out) and `checkOnly` (only checks finished work, such as an
 * API key). `yours`: an order was chosen (else cli-baton may start with another one that did better). `stamp`: the
 * saved order it shows, sent back with a save so that one made meanwhile isn't overwritten.
 */
export async function agentsOrder(gw) {
  syncTargets(gw);
  const c = await choices(gw), used = await usedModels(gw);
  return { yours: c.yours, stamp: modelOrderStamp(gw), opencode: Boolean(gw.config.targets.opencode), order: c.order.map((e) => row(e, "finishes", used)), more: c.more.map((e) => row(e, "unused", used)), checkOnly: c.checkOnly.map((e) => row(e, "checks", used)) };
}

/** Another OpenCode model by part of its name (at most 15), or an agent already here that fits it. */
export async function findAgents(gw, q, { models } = {}) {
  syncTargets(gw);
  const text = String(q ?? "").trim().slice(0, 100);
  if (!text) return [];
  const c = await choices(gw), used = await usedModels(gw);
  const hits = await find(gw, text, [...c.order, ...c.more], models);
  const inOrder = new Set(c.order.map((e) => e.id));
  return hits.slice(0, 15).map((e) => row(e, e.id && inOrder.has(e.id) ? "finishes" : "unused", used));
}

let saving = null;
const refuse = (why, extra = {}) => ({ ok: false, why, ...extra });
const CHANGED = "The list was changed meanwhile, in the terminal or another window. Here it is as it is now; nothing was changed.";

/**
 * Saves the order the page sends: `order`, refs from the list (or a found OpenCode model as "opencode:<model>"),
 * first to last; `skip`, refs left out; `stamp`, the saved order the page showed. One save at a time, and none over
 * an order saved meanwhile (in the terminal or another window). At most three models never used in OpenCode, each
 * asked the one short question `keepAnswering` asks first, at the same time; one that doesn't answer is left out,
 * with what came back in `said`. Anything else that isn't right is refused, and then nothing changes.
 */
export async function saveAgentsOrder(gw, ask = {}, opts = {}) {
  if (saving) return refuse("Another change to this list is being saved. Try again in a moment; nothing was changed.");
  saving = (async () => {
    try { return await saveNow(gw, ask ?? {}, opts); }
    catch (e) { return refuse(`It couldn't be saved: ${gw.redact(String(e?.message ?? e)).split("\n")[0]}. Nothing was changed.`); }
  })();
  try { return await saving; } finally { saving = null; }
}

async function saveNow(gw, { order = [], skip = [], stamp } = {}, { adapter } = {}) {
  if (!Array.isArray(order) || !Array.isArray(skip) || order.length > 50 || skip.length > 50) return refuse("The list didn't come through whole. Nothing was changed.");
  syncTargets(gw);
  if (typeof stamp === "string" && stamp !== modelOrderStamp(gw)) return refuse(CHANGED, { changed: true });
  const c = await choices(gw);
  const targets = gw.config.targets;
  const status = new Map(gw.status().targets.map((s) => [s.target, s]));
  const works = (id) => Boolean(status.get(id)?.capabilities?.agentMode);
  // Every agent that is there counts, also one the list didn't show.
  const known = new Map([...c.order, ...c.more, ...c.checkOnly].map((e) => [refOf(e), e]));
  for (const id of Object.keys(targets)) if (!known.has(id)) known.set(id, { id, adapter: targets[id].adapter, model: targets[id].model ?? null });
  const entries = [], seen = new Set();
  for (const ref of order) {
    if (typeof ref !== "string") return refuse("The list didn't come through whole. Nothing was changed.");
    let e = known.get(ref);
    if (!e) {
      const model = ref.startsWith("opencode:") ? ref.slice(9) : null;
      if (!(model && targets.opencode && OPENCODE_MODEL_ID.test(model) && model.length <= 200)) return refuse(`${model ?? ref} isn't an agent on this computer. Nothing was changed.`);
      // An OpenCode model that is already an agent here is that agent.
      e = [...known.values()].find((x) => x.adapter === "opencode" && x.model === model && x.id) ?? { id: null, adapter: "opencode", model };
    }
    if (e.id && !works(e.id)) return refuse(`${row(e, "checks", new Set()).name} only checks finished work: it can't finish tasks. Nothing was changed.`);
    const key = e.id ?? `opencode:${e.model}`;
    if (!seen.has(key)) { seen.add(key); entries.push(e); }
  }
  if (!entries.length) return refuse("Keep at least one agent to finish your tasks. Nothing was changed.");
  const used = await usedModels(gw);
  const fresh = entries.filter((e) => e.adapter === "opencode" && !e.id && !used.has(e.model));
  if (fresh.length > MAX_NEW) return refuse(`Add at most ${MAX_NEW} new OpenCode models at a time: each is asked one short question first. Nothing was changed.`);
  const said = [];
  const answered = new Set((await Promise.all(fresh.map((e) => keepAnswering(gw, [e], { say: (t) => said.push(String(t).replace(/^✗ /, "")), ...(adapter ? { adapter } : {}) })))).flat());
  const kept = entries.filter((e) => !fresh.includes(e) || answered.has(e));
  if (!kept.length) return refuse("None of them answered, so nothing was changed.", { said });
  // Asking takes a while: an order saved meanwhile wins.
  if (typeof stamp === "string" && stamp !== modelOrderStamp(gw)) return refuse(CHANGED, { changed: true, said });
  const ids = new Set(kept.map((e) => e.id).filter(Boolean));
  const asked = skip.filter((r) => typeof r === "string" && known.get(r)?.id).map((r) => known.get(r).id);
  const left = [...new Set([...asked, ...(readModelOrder(gw)?.skip ?? [])])].filter((id) => !ids.has(id));
  save(gw, kept, { skip: left });
  syncTargets(gw);
  return { ok: true, said, ...(await agentsOrder(gw)) };
}
