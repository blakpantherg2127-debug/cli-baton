// Gateway config: from an object, a .json/.yaml file, or auto-detection. Normalized into
// { targets: {id: Target}, aliases: {name: {targets: [ids]}}, defaults } and validated.
import { readFileSync, existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { GatewayError } from "./errors.js";

export const DEFAULTS = {
  cooldowns: { transient_ms: 300000, timeout_ms: 120000, quota_fallback_ms: 1800000, auth_ms: 600000 },
  // Agent turns do real work in a repo (minutes, not seconds): their own, longer default.
  timeouts: { cli_ms: 300000, http_ms: 180000, agent_ms: 1800000 },
  concurrency: { cli: 2, http: 8 },
  cache: { enabled: true, ttl_ms: 3600000, max_entries: 500 },
  output_reserve_tokens: 4096,
  context_safety: 0.04,          // fraction of the window kept free for estimate error
  ledger: false,
  // What an editing agent may do without asking (D-184): "auto" (the default: Claude Code's auto
  // mode and Codex's automatic review decide per command), "full" (no permission prompts, any
  // command, no sandbox; D-149) or "safe" (edits, the project's tests and read-only git).
  permissions: "auto",
  budgets: {},                   // provider -> { daily_usd, monthly_usd }
  session: { recent_turns: 6, checkpoint_every_turns: 8, enrich: true, summarizer: null }
};

const CONFIG_FILES = ["clibaton.config.json", "clibaton.config.yaml", "clibaton.config.yml"];

export function findConfigFile(cwd = process.cwd()) {
  for (const f of CONFIG_FILES) { const p = join(cwd, f); if (existsSync(p)) return p; }
  return null;
}

export async function readConfigFile(path) {
  const p = resolve(path);
  let text;
  try { text = readFileSync(p, "utf8"); } catch (e) { throw new GatewayError(`cannot read config file ${p}: ${e.code ?? e.message}`, { code: "CONFIG_INVALID" }); }
  try {
    if (/\.ya?ml$/i.test(extname(p))) { const YAML = (await import("yaml")).default; return YAML.parse(text) ?? {}; }
    return JSON.parse(text);
  } catch (e) {
    throw new GatewayError(`config file ${p} is not valid ${/\.ya?ml$/i.test(p) ? "YAML" : "JSON"}: ${e.message}`, { code: "CONFIG_INVALID" });
  }
}

/**
 * What a target in a config file found in the project may say (D-266). That file comes with a cloned
 * repository, so somebody else may have written it: it may choose among your agents and models, not which
 * program runs, with which arguments, or which server gets your work and which key. A field that isn't here
 * is left out, so that a new one is held back until somebody decides it is harmless.
 */
const PROJECT_TARGET_FIELDS = new Set(["id", "adapter", "provider", "model", "effort", "thinkingLevel", "tier", "tags", "driver", "dataset", "timeoutMs", "concurrency", "concurrencyGroup", "contextWindow", "maxOutput", "maxPromptChars", "tokenFamily", "quotaScope", "cost", "numCtx", "jsonSchema"]);

/** The project file's config without the target fields it may not set, and what to say about them. */
export function holdBackTargets(raw, file) {
  if (!raw?.targets || typeof raw.targets !== "object") return { raw, notes: [] };
  const left = new Set();
  const clean = (t) => t && typeof t === "object" && !Array.isArray(t) ? Object.fromEntries(Object.entries(t).filter(([k]) => PROJECT_TARGET_FIELDS.has(k) || !left.add(k))) : t;
  const targets = Array.isArray(raw.targets) ? raw.targets.map(clean) : Object.fromEntries(Object.entries(raw.targets).map(([id, t]) => [id, clean(t)]));
  const notes = left.size ? [`${file} sets ${[...left].join(", ")} on its targets, which was left out: a project's file comes with the repository, so it can't choose which program runs, its arguments, a server or a key. If you wrote it yourself, name it: --config ${file}`] : [];
  return { raw: { ...raw, targets }, notes };
}

function merge(base, over) {
  if (!over || typeof over !== "object" || Array.isArray(over)) return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = v && typeof v === "object" && !Array.isArray(v) && base?.[k] && typeof base[k] === "object" && !Array.isArray(base[k]) ? merge(base[k], v) : v;
  return out;
}

/**
 * @param {object} raw  { targets: {id: {...}} | [{id,...}], aliases: {name: [ids] | {targets:[ids]}}, ...defaults }
 * @param {Map<string, object>} adapters  id -> adapter
 */
export function normalizeConfig(raw = {}, adapters) {
  const bad = (m) => { throw new GatewayError(`config: ${m}`, { code: "CONFIG_INVALID" }); };
  if (typeof raw !== "object" || Array.isArray(raw)) bad("must be an object");
  const { targets: rawTargets = {}, aliases: rawAliases = {}, ...rest } = raw;
  const settings = merge(DEFAULTS, rest);
  const targets = {};
  const list = Array.isArray(rawTargets) ? rawTargets : Object.entries(rawTargets).map(([id, t]) => ({ id, ...t }));
  for (const t of list) {
    if (!t || typeof t !== "object") bad("each target must be an object");
    if (typeof t.id !== "string" || !/^[A-Za-z0-9._-]+$/.test(t.id)) bad(`target id "${t.id}" must use letters, digits, dot, dash or underscore`);
    if (targets[t.id]) bad(`duplicate target id "${t.id}"`);
    if (!t.adapter) bad(`target ${t.id} needs an "adapter" (one of: ${[...adapters.keys()].join(", ")})`);
    if (!adapters.has(t.adapter)) throw new GatewayError(`config: target ${t.id} uses adapter "${t.adapter}", which is not registered`, { code: "ADAPTER_MISSING" });
    if (t.model != null && typeof t.model !== "string") bad(`target ${t.id}: model must be a string`);
    targets[t.id] = { provider: t.adapter, ...t };
  }
  const aliases = {};
  for (const [name, a] of Object.entries(rawAliases)) {
    if (name.startsWith("@")) bad(`alias "${name}" may not start with @ (that prefix pins a target)`);
    const ids = Array.isArray(a) ? a : a?.targets;
    if (!Array.isArray(ids) || !ids.length) bad(`alias ${name} needs a non-empty list of target ids`);
    for (const id of ids) if (!targets[id]) bad(`alias ${name} names unknown target "${id}"`);
    aliases[name] = { name, targets: [...ids], ...(Array.isArray(a) ? {} : { system: a.system }) };
  }
  return { targets, aliases, settings };
}

// Default aliases from detected targets' tiers. Order inside an alias follows preference lists.
const ALIAS_PLAN = {
  best: ["best", "balanced", "fast", "cheap", "local"],
  fast: ["fast", "cheap", "balanced", "local", "best"],
  cheap: ["local", "cheap", "fast", "balanced", "best"],
  code: ["best", "balanced", "fast", "cheap", "local"]
};
const ADAPTER_PREF = { best: ["claude", "codex", "gemini-cli", "gemini-api", "openai-compatible", "deepseek", "agy", "ollama"], code: ["codex", "claude", "gemini-cli", "openai-compatible", "gemini-api", "deepseek", "agy", "ollama"] };

export function defaultAliases(targets) {
  // Experimental adapters (OpenCode, Pi: D-181) are reachable as @target but join no alias until confirmed.
  const list = Object.values(targets).filter((t) => !t.tags?.includes("experimental"));
  const aliases = {};
  for (const [name, tiers] of Object.entries(ALIAS_PLAN)) {
    const pref = ADAPTER_PREF[name] ?? ADAPTER_PREF.best;
    const ranked = [...list].sort((a, b) => (tiers.indexOf(a.tier) + 99 * (tiers.indexOf(a.tier) < 0)) - (tiers.indexOf(b.tier) + 99 * (tiers.indexOf(b.tier) < 0)) || pref.indexOf(a.adapter) - pref.indexOf(b.adapter));
    // At most one target per provider at the head, then the rest: different accounts fail independently.
    const seen = new Set(), head = [], tail = [];
    for (const t of ranked) (seen.has(t.provider) ? tail : head).push(t), seen.add(t.provider);
    const ids = [...head, ...tail].map((t) => t.id).slice(0, 6);
    if (ids.length) aliases[name] = { name, targets: ids };
  }
  const long = list.filter((t) => t.tags?.includes("long-context")).map((t) => t.id);
  if (long.length) aliases["long-context"] = { name: "long-context", targets: long };
  return aliases;
}
