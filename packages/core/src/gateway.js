// The gateway: resolve alias -> ordered targets, compile context per target, invoke adapters with
// cooldowns, budgets, concurrency and validation-driven failover, and keep portable sessions.
// Grew out of an earlier single-user prototype's router, decoupled from HTTP.
import { many } from "./words.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, appendFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, relative, isAbsolute } from "node:path";
import { GatewayError, classifyError, coolsTarget, ERROR_CODES } from "./errors.js";
import { createRedactor, redactDeep } from "./redact.js";
import { runProcess } from "./process.js";
import { compileContext } from "./context.js";
import { estimateTokens, Calibration } from "./tokens.js";
import { capabilitiesOf } from "./adapter.js";
import { readModelOrder } from "./model-order.js";
import { normalizeConfig, readConfigFile, holdBackTargets, findConfigFile, defaultAliases, DEFAULTS } from "./config.js";
import { StateStore, defaultSharedDir, nextPeriodStart } from "./state.js";
import { blockingWindow } from "./quota.js";
import { SessionStore, checkSessionId, NOTE_KINDS } from "./sessions.js";
import { SPEC_ID, exportSession, validateSession, parseSessionText, upgradeRecord, fromClaudeCode, fromCodexRollout, unknownNote } from "./spec.js";
import { fromGeminiSession, fromPiSession, fromOpenCodeExport } from "./agent-logs.js";
import { forgetPassedOn, passOnMode, passedOnText } from "./pass-on.js";
import { buildSkeleton, renderHandoff, renderEarlier, handoffVariants, mergeHandoff, HANDOFF_SCHEMA, enrichmentPrompt, splitSentences, RE, isAsk, isOwnPrompt, usersWords } from "./handoff.js";
import { buildCodeMap, rankFiles, codeMapTokens } from "./code-map.js";
import { historyLine, hasBatonMcp } from "./history.js";
// The handoff file an interactive agent reads has no input budget of its own: its code map gets 2% of this.
const HANDOFF_FILE_BUDGET = 32000;
import { validateSchema, applyRules, ruleHints, parseJsonPayload, compileSchema } from "./schema.js";
import { toPrompt, contentText } from "./prompt.js";
import { captureGit, runVerify, workspaceRecord, renderWorkspace, pythonPathFirst } from "./workspace.js";
import { builtinAdapters } from "./adapters/index.js";
import { MemoryStore } from "./memory.js";
import { lessonsFor } from "./lessons.js";
import { AUTO_CLIS, effectivePermissions } from "./permissions.js";

/** How much an editing turn may do without asking (D-184). */
export const PERMISSION_MODES = ["auto", "full", "safe"];

class Semaphore {
  constructor(max) { this.max = Math.max(1, max); this.active = 0; this.queue = []; }
  async acquire(signal) {
    if (this.active < this.max) { this.active++; return; }
    await new Promise((res, rej) => {
      const entry = { res, rej };
      this.queue.push(entry);
      signal?.addEventListener("abort", () => { const i = this.queue.indexOf(entry); if (i >= 0) { this.queue.splice(i, 1); rej(signal.reason); } }, { once: true });
    });
    this.active++;
  }
  release() { this.active--; const n = this.queue.shift(); if (n) n.res(); }
}

/** @param {import("../types/index.js").GatewayOptions} [opts] */
export async function createGateway(opts = {}) {
  const gw = new Gateway(opts);
  await gw.init();
  return gw;
}

/** About how many tokens of raw turns a hand-over sends whole (D-359): the newest, within this. */
export const RAW_TURN_TOKENS = 12000;

/**
 * Which raw turns a hand-over sends (D-359): the newest whole, up to RAW_TURN_TOKENS, and always the person's
 * last request and every message of theirs after it (a correction), wherever they are. `cut` is how many of
 * the oldest turns are left out of the newest block.
 */
export function rawTurnsToKeep(turns, budget = RAW_TURN_TOKENS) {
  const keep = new Set(), tok = (t) => t.tokens ?? estimateTokens(t.text);
  let used = 0, cut = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const n = tok(turns[i]);
    if (used + n > budget && keep.size) { cut = i + 1; break; }
    keep.add(i); used += n;
  }
  let ask = -1;
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i].role === "user" && isAsk(turns[i].text) && !isOwnPrompt(turns[i].text)) { ask = i; break; }
  if (ask >= 0) for (let i = ask; i < turns.length; i++) if (turns[i].role === "user" && !isOwnPrompt(turns[i].text)) keep.add(i);
  return { keep, cut };
}

const plainWords = (t) => String(t ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * The person's requests in the turns a hand-over leaves out that the structured part doesn't hold, one line
 * each, at most 200 characters, so none is missing (measured on 11 real sessions: 3 of 142 were). A request is
 * held when the start of its first sentence is in `held`, the shortest form of the structured part.
 */
export function requestsNotHeld(turns, cut, keep, held) {
  const inHeld = plainWords(held), out = [];
  for (let i = 0; i < cut; i++) {
    const t = turns[i];
    if (keep.has(i) || t.role !== "user" || isOwnPrompt(t.text)) continue;
    const words = usersWords(t.text).replace(/\s+/g, " ").trim();
    if (!words || !isAsk(words)) continue;
    const start = plainWords(splitSentences(words)[0] ?? words).slice(0, 60).trim();
    if (start && inHeld.includes(start)) continue;
    out.push(`- ${words.length > 198 ? `${words.slice(0, 197).trimEnd()}…` : words}`);
  }
  return out;
}

export class Gateway {
  constructor(opts = {}) {
    this.opts = opts;
    this.env = { ...(opts.env ?? process.env) };
    this.now = opts.now ?? Date.now;
    this.redact = createRedactor({ env: this.env, secrets: opts.secrets ?? [] });
    this.log = opts.logger ?? { debug() {}, info() {}, warn() {}, error() {} };
    this.listeners = new Map();
    this.semaphores = new Map();
    this.cache = new Map();
    this.calibration = new Calibration();
    this.closed = false;
    this.closer = new AbortController();
    this.inflight = new Set();
    this.detected = [];
    this.routingPolicy = opts.routingPolicy ?? null;
    // A short code map in coding handoffs (D-164); `--no-code-map` or `codeMap: false` turns it off.
    this.codeMap = opts.codeMap !== false;
  }

  /** Install or remove a routing policy: { orderFor(alias, slice, targets, { explore }) -> { order, explored } }. */
  setRoutingPolicy(policy) { this.routingPolicy = policy ?? null; }

  async init() {
    const o = this.opts;
    this.adapters = new Map();
    for (const a of [...builtinAdapters, ...(o.adapters ?? [])]) this.adapters.set(a.id, a);
    const cwd = resolve(o.cwd ?? process.cwd());
    this.cwd = cwd;
    let raw = {}, projectFile = null;
    if (typeof o.config === "string") raw = await readConfigFile(resolve(cwd, o.config));
    else if (o.config && typeof o.config === "object") raw = o.config;
    else { const f = findConfigFile(cwd); if (f) { raw = await readConfigFile(f); projectFile = f; } }
    let targetNotes = [];
    if (projectFile) ({ raw, notes: targetNotes } = holdBackTargets(raw, projectFile));
    const shared = o.sharedStateDir === false ? null : (o.sharedStateDir ?? defaultSharedDir(this.env));
    this.sharedDir = shared; // the user's model order lives here too (D-182), read by OpenCode's detection (D-229)
    const hasTargets = raw.targets && Object.keys(raw.targets).length > 0;
    const detect = o.detect ?? !hasTargets;
    if (detect) {
      const found = await this.detectTargets({ fresh: o.freshModels === true, ...(typeof detect === "object" ? detect : {}) });
      const targets = { ...Object.fromEntries(found.map((t) => [t.id, t])), ...(Array.isArray(raw.targets) ? Object.fromEntries(raw.targets.map((t) => [t.id, t])) : raw.targets ?? {}) };
      raw = { ...raw, targets };
    }
    const cfg = normalizeConfig(raw, this.adapters);
    if (!Object.keys(cfg.aliases).length || detect) cfg.aliases = { ...defaultAliases(cfg.targets), ...cfg.aliases };
    this.config = cfg;
    this.settings = cfg.settings;
    // D-266: a config file found in the project came with the repository. It may make the permissions
    // stricter than yours, never looser, and it can't add a notification target. A config you name
    // (--config) or pass in code is your own choice, as before.
    this.projectConfigFile = projectFile;
    {
      const { settingValue, readUserSettings, settingsBroken } = await import("./settings.js");
      const own = !projectFile && raw.permissions != null;
      const r = settingValue("permissions", { env: {}, project: projectFile ? raw : null, projectFile, user: own ? { permissions: raw.permissions } : readUserSettings(this.env), broken: own ? null : settingsBroken(this.env) });
      this.permissionSetting = r.value;
      this.settingNotes = [...(r.ignored ? [r.ignored] : []), ...targetNotes];
    }
    this.notifyConfig = projectFile ? null : cfg.settings?.notify ?? null;
    // State: machine-wide (cooldowns) and project (sessions, memory, ledger).
    this.state = new StateStore({ dir: shared, now: this.now });
    this.stateDir = o.stateDir === false ? null : resolve(cwd, o.stateDir ?? ".clibaton");
    this.sessionStore = new SessionStore({ dir: this.stateDir, redact: this.redact, now: this.now });
    this.memoryStore = new MemoryStore({ cwd, stateDir: this.stateDir });
    this.workDir = join(shared ?? join(tmpdir(), "cli-baton"), "work");
    mkdirSync(this.workDir, { recursive: true });
    this.sessions = this.sessionApi();
    this.memory = this.memoryStore.api();
    return this;
  }

  async detectTargets(dopts = {}) {
    const only = dopts.adapters ? new Set(dopts.adapters) : null;
    const ctx = { ...this.baseCtx(this.closer.signal, 5000), cacheDir: this.sharedDir || null, fresh: dopts.fresh === true, pickedModels: readModelOrder(this)?.opencode ?? {} };
    const out = [];
    this.detected = [];
    // All at once: one after another, the slowest programs made every command wait (D-308).
    const asked = [...this.adapters.values()].filter((a) => a.detect && (!only || only.has(a.id))).map((a) => ({ a, answer: (async () => a.detect(ctx))().then((found) => ({ found }), (error) => ({ error })) }));
    for (const { a, answer } of asked) {
      try {
        const { found, error } = await answer;
        if (error) throw error;
        const ok = found.filter((t) => !t.skip);
        const skip = found.find((t) => t.skip);
        this.detected.push(ok.length ? { adapter: a.id, found: true, targets: ok.map((t) => t.id) } : { adapter: a.id, found: false, reason: skip?.skip ?? "not installed / no key" });
        out.push(...ok.map((t) => ({ adapter: a.id, ...t })));
      } catch (e) {
        this.detected.push({ adapter: a.id, found: false, reason: this.redact(e.message) });
      }
    }
    return out;
  }

  // ---------------- events ----------------
  on(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(fn);
    return () => this.listeners.get(name)?.delete(fn);
  }
  emit(name, payload) {
    const fns = [...(this.listeners.get(name) ?? []), ...(this.listeners.get("*") ?? [])];
    if (!fns.length) return;
    const ev = redactDeep({ type: name, ts: this.now(), ...payload }, this.redact);
    for (const fn of fns) { try { fn(ev); } catch (e) { this.log.warn(`event listener for ${name} threw: ${e.message}`); } }
  }

  // ---------------- target state ----------------
  caps(target) { return capabilitiesOf(this.adapters.get(target.adapter), target); }

  budgetBlock(target) {
    const cap = this.settings.budgets?.[target.provider];
    if (!cap) return null;
    for (const [period, key] of [["day", "daily_usd"], ["month", "monthly_usd"]]) {
      if (cap[key] == null) continue;
      const spent = this.state.spent(target.provider, period);
      if (spent >= cap[key]) return { period, cap: cap[key], spent, until: nextPeriodStart(period, this.now()) };
    }
    return null;
  }

  targetState(id) {
    const t = this.config.targets[id];
    if (!t) return { target: id, state: "unknown" };
    const base = { target: id, adapter: t.adapter, provider: t.provider, model: t.model ?? null };
    const c = this.state.cooldown(id);
    if (c) return { ...base, state: c.cls === "auth" ? "unavailable" : "cooling", until: c.until, cls: c.cls, code: c.code, reason: c.reason, ...(c.hint ? { hint: c.hint } : {}) };
    // The provider's own quota signal says calls are refused: cool until its official reset.
    const q = this.state.quota(t.provider);
    if (q?.allowed === false) {
      const w = blockingWindow(q, this.now());
      if (w?.resetsAt && w.resetsAt > this.now()) return { ...base, state: "cooling", until: w.resetsAt, cls: "quota", code: "QUOTA_LIMIT", reason: `${q.source}: ${w.name} window at ${w.usedPercent ?? "?"}%, refused until reset` };
    }
    const b = this.budgetBlock(t);
    if (b) return { ...base, state: "over-budget", until: b.until, cls: "budget", code: "BUDGET_EXCEEDED", reason: `${b.period} cap $${b.cap} reached ($${b.spent.toFixed(4)})` };
    return { ...base, state: "ready" };
  }

  status() {
    const targets = Object.keys(this.config.targets).map((id) => ({ ...this.targetState(id), capabilities: this.caps(this.config.targets[id]) }));
    const byId = Object.fromEntries(targets.map((t) => [t.target, t]));
    const aliases = Object.values(this.config.aliases).map((a) => {
      const ready = a.targets.filter((id) => byId[id]?.state === "ready");
      const waits = a.targets.map((id) => byId[id]?.until).filter(Boolean);
      return { alias: a.name, targets: a.targets, ready, available: ready.length > 0, nextReadyAt: ready.length ? null : waits.length ? Math.min(...waits) : null };
    });
    return { targets, aliases, detected: this.detected };
  }

  clearCooldown(targetId) { this.state.clearCooldown(targetId); }

  /**
   * Capability report per installed tool: version, drivers (available / selected) and features.
   * Probes run the CLI's --version and --help only; no model calls.
   */
  async doctor() {
    const ctx = this.baseCtx(this.closer.signal, 30000);
    const asked = [];
    const seen = new Set();
    // Every adapter that can probe, with or without targets (an installed but signed-out CLI too).
    const candidates = [...Object.values(this.config.targets), ...[...this.adapters.values()].filter((a) => a.probe && !Object.values(this.config.targets).some((t) => t.adapter === a.id)).map((a) => ({ adapter: a.id }))];
    for (const t of candidates) {
      const a = this.adapters.get(t.adapter);
      if (!a?.probe) continue;
      const key = `${a.id}|${t.bin ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      asked.push((async () => ({ adapter: a.id, targets: Object.values(this.config.targets).filter((x) => x.adapter === a.id).map((x) => x.id), ...(await a.probe(ctx, t)) }))().catch((e) => ({ adapter: a.id, installed: null, reason: this.redact(e.message) })));
    }
    const out = await Promise.all(asked);
    ctx.cleanup();
    return out;
  }

  /**
   * Quota per provider. With refresh, adapters that expose an official account read (Codex
   * app-server) are asked now; otherwise the last snapshot seen in a call is returned.
   * @returns {Promise<Array<{provider, snapshot, history, cooldown}>>}
   */
  /**
   * A target's usage, read live when its adapter can (Codex: account/rateLimits/read, no model
   * call) and the last reading is older than `maxAgeMs`. Returns the snapshot or null; never throws.
   * Relays use it before choosing an agent, since `codex exec` turns don't report usage (D-161).
   */
  async freshQuota(targetId, { maxAgeMs = 600000 } = {}) {
    const t = this.config.targets[targetId];
    const a = t && this.adapters.get(t.adapter);
    const snap = t ? this.state.quota(t.provider) : null;
    if (!a?.quota || (snap?.at && this.now() - snap.at < maxAgeMs)) return snap ?? null;
    try {
      const fresh = await a.quota(this.baseCtx(this.closer.signal, 45000), t);
      if (fresh) this.recordQuota(t, fresh);
      return fresh ?? snap ?? null;
    } catch { return snap ?? null; }
  }

  async quota({ refresh = false } = {}) {
    const providers = new Map();
    for (const t of Object.values(this.config.targets)) if (!providers.has(t.provider)) providers.set(t.provider, t);
    const out = [];
    for (const [provider, t] of providers) {
      const a = this.adapters.get(t.adapter);
      let error = null;
      if (refresh && a?.quota) {
        try {
          const snap = await a.quota(this.baseCtx(this.closer.signal, 45000), t);
          if (snap) this.recordQuota(t, snap);
        } catch (e) { error = this.redact(e.message).slice(0, 300); }
      }
      const cooldowns = Object.values(this.config.targets).filter((x) => x.provider === provider).map((x) => ({ target: x.id, ...this.state.cooldown(x.id) })).filter((c) => c.until);
      out.push({ provider, adapter: t.adapter, snapshot: this.state.quota(provider), history: this.state.quotaHistory(provider), cooldowns, error });
    }
    return out;
  }

  resolveModel(name) {
    if (typeof name !== "string" || !name) throw new GatewayError("model must be an alias name or @target-id", { code: "INVALID_REQUEST" });
    if (name.startsWith("@")) {
      const id = name.slice(1);
      if (!this.config.targets[id]) throw new GatewayError(`unknown target "${id}"`, { code: "UNKNOWN_MODEL", hint: `Known targets: ${Object.keys(this.config.targets).join(", ") || "(none)"}` });
      return { alias: null, targets: [id] };
    }
    if (this.config.aliases[name]) return { alias: name, targets: [...this.config.aliases[name].targets] };
    if (this.config.targets[name]) return { alias: null, targets: [name] };
    const known = Object.keys(this.config.aliases);
    if (!Object.keys(this.config.targets).length) throw new GatewayError("no targets are configured or detected", { code: "NO_TARGETS" });
    throw new GatewayError(`unknown alias "${name}"`, { code: "UNKNOWN_MODEL", hint: `Use one of: ${known.join(", ") || "(none)"}, or @<target-id>.` });
  }

  semaphoreFor(target) {
    const key = target.concurrencyGroup ?? target.provider;
    if (!this.semaphores.has(key)) {
      const kind = this.adapters.get(target.adapter)?.kind ?? "http";
      this.semaphores.set(key, new Semaphore(target.concurrency ?? this.settings.concurrency[kind] ?? 2));
    }
    return this.semaphores.get(key);
  }

  // ---------------- invoke context ----------------
  baseCtx(signal, timeoutMs, env = this.env) {
    const temps = [];
    return {
      env,
      signal,
      timeoutMs,
      now: this.now,
      workDir: this.workDir,
      redact: this.redact,
      log: this.log,
      spawn: (o) => runProcess({ timeoutMs, ...o, env: o.env ?? env, signal }),
      fetch: (url, o = {}) => fetch(url, { ...o, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) }),
      tmpDir: async () => { const d = mkdtempSync(join(this.workDir, "t-")); temps.push(d); return d; },
      cleanup: () => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); }
    };
  }

  // ---------------- public calls ----------------
  /** @returns {Promise<import("../types/index.js").RunResult>} */
  run(model, input, opts = {}) { return this.execute(model, input, opts, null); }

  stream(model, input, opts = {}) {
    const queue = [];
    let wake = null, done = false, failure = null;
    const push = (ev) => { queue.push(ev); wake?.(); };
    const result = this.execute(model, input, opts, push).then(
      (r) => { push({ type: "done", result: r }); done = true; wake?.(); return r; },
      (e) => { failure = e; done = true; wake?.(); throw e; }
    );
    result.catch(() => {}); // surfaced through iteration or .result
    return {
      result,
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queue.length) yield queue.shift();
          if (done) { if (failure) throw failure; return; }
          await new Promise((r) => (wake = r));
          wake = null;
        }
      }
    };
  }

  async close() {
    this.closed = true;
    this.closer.abort(new GatewayError("gateway closed", { code: "GATEWAY_CLOSED" }));
    await Promise.allSettled([...this.inflight]);
  }

  // ---------------- the attempt loop ----------------
  async execute(model, input, opts, onEvent) {
    if (this.closed) throw new GatewayError("gateway is closed", { code: "GATEWAY_CLOSED" });
    const p = this._execute(model, input, opts, onEvent);
    this.inflight.add(p);
    try { return await p; } finally { this.inflight.delete(p); }
  }

  async _execute(model, input, opts, onEvent) {
    const started = this.now();
    const requestId = `cg-${randomUUID()}`;
    validateOptions(opts);
    const resolved = this.resolveModel(model);
    const alias = resolved.alias;
    const slice = String(opts.tags?.slice ?? "default");
    let targets = resolved.targets;
    let explored = false;
    // Optional routing policy (e.g. cli-baton-learn): may reorder an alias, never adds targets.
    if (alias && this.routingPolicy && targets.length > 1) {
      const r = this.routingPolicy.orderFor(alias, slice, targets, { explore: opts.explore !== false }) ?? {};
      if (Array.isArray(r.order)) { targets = [...r.order.filter((t) => targets.includes(t)), ...targets.filter((t) => !r.order.includes(t))]; explored = Boolean(r.explored); }
    }
    const req = normalizeInput(input);
    const signal = opts.signal ? AbortSignal.any([opts.signal, this.closer.signal]) : this.closer.signal;
    const session = opts.sessionId ? this.sessionStore.load(checkSessionId(opts.sessionId)) : null;
    if (session && req.history.length) throw new GatewayError("with sessionId, pass only the new user turn (string, or system + one user message); the session holds the history", { code: "INVALID_REQUEST" });
    const hints = ruleHints(opts.validate);
    if (hints.length) req.user += `\n\n${hints.join("\n")}`;
    const system = [this.config.aliases[alias]?.system, opts.system, req.system].filter(Boolean).join("\n\n");
    const memory = this.projectMemory(await this.memoryStore.injectText());
    const cacheKey = this.cacheKeyFor(model, req, system, opts, session);
    if (cacheKey) {
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expires > this.now()) {
        const r = { ...hit.result, requestId, cached: true, attempts: [], latencyMs: this.now() - started, cost: { usd: 0, basis: "cache" } };
        this.emit("result", { requestId, target: r.target, alias, slice, cached: true, usd: 0 });
        return r;
      }
    }
    const attempts = [];
    let streamed = false;
    for (const id of targets) {
      throwIfAborted(signal);
      const target = this.config.targets[id];
      const adapter = this.adapters.get(target.adapter);
      const caps = this.caps(target);
      const st = this.targetState(id);
      if (st.state !== "ready") {
        attempts.push({ target: id, outcome: "skipped", state: st.state, cls: st.cls, code: st.code, until: st.until, reason: st.reason, hint: st.hint });
        continue;
      }
      if (opts.mode === "agent" && !caps.agentMode) {
        attempts.push({ target: id, outcome: "skipped", state: "unsupported", cls: "other", reason: "agent mode not supported by this adapter" });
        continue;
      }
      if (opts.mode === "agent" && caps.readOnlyAgent === false && opts.allowEdits !== true) {
        attempts.push({ target: id, outcome: "skipped", state: "unsupported", cls: "other", reason: `${target.adapter} applies its own permission settings in agent mode and may edit files, so it is only used with allowEdits`, hint: "Pass allowEdits (CLI: --allow-edits) to let it work in this folder." });
        continue;
      }

      // Context for this target: native resume (same backend continues its own session) or full compile.
      const native = this.nativePlan(session, id, caps);
      const isSwitch = Boolean(session?.turns.length && session.lastTarget && session.lastTarget !== id);
      let compiled;
      try {
        compiled = await this.compileFor({ target, caps, req, system, memory, session, native, opts });
      } catch (e) {
        if (e.code !== "CONTEXT_OVERFLOW") throw e;
        attempts.push({ target: id, outcome: "skipped", cls: e.cls, code: e.code, reason: e.message, details: e.details });
        continue;
      }
      const est = this.costEstimate(caps, compiled.tokens, opts.maxTokens ?? caps.maxOutput);
      if (opts.budget?.usd != null && est > opts.budget.usd) {
        attempts.push({ target: id, outcome: "skipped", cls: "budget", code: "BUDGET_EXCEEDED", reason: `estimated $${est.toFixed(4)} > budget $${opts.budget.usd}` });
        continue;
      }

      const sem = this.semaphoreFor(target);
      await sem.acquire(signal);
      const st2 = this.targetState(id); // another call may have hit a wall while we waited
      if (st2.state !== "ready") { sem.release(); attempts.push({ target: id, outcome: "skipped", state: st2.state, cls: st2.cls, code: st2.code, until: st2.until, reason: st2.reason, hint: st2.hint }); continue; }

      const timeoutMs = opts.timeoutMs ?? target.timeoutMs ?? (opts.mode === "agent" ? this.settings.timeouts.agent_ms ?? 1800000 : adapter.kind === "cli" ? this.settings.timeouts.cli_ms : this.settings.timeouts.http_ms);
      const attemptCtl = new AbortController();
      const attemptSignal = AbortSignal.any([signal, attemptCtl.signal]);
      const invokeReq = {
        target, system: compiled.system, messages: compiled.messages, prompt: toPrompt(compiled),
        ...(opts.images?.length && caps.images ? { images: opts.images } : {}),
        schema: opts.schema ?? null, temperature: opts.temperature, maxTokens: opts.maxTokens,
        mode: opts.mode ?? "completion", cwd: opts.cwd ? resolve(opts.cwd) : this.cwd, native,
        // A checker that reads the work itself, read-only, in this folder (D-357): only CLIs that support it.
        readHere: opts.readHere === true && Boolean(opts.cwd),
        // Opt-in, agent mode only: the vendor's official "edit files in this folder" mode. Never
        // a bypass of command approvals (D-59).
        allowEdits: opts.allowEdits === true && opts.mode === "agent",
        // The project's tests, which an editing agent may run itself (cli-baton runs them after
        // every turn anyway); adapters that ask before every command allow just these (D-148).
        allowCommands: opts.allowEdits === true && opts.mode === "agent" && opts.verify ? [opts.verify] : [],
        // How much an editing turn may do without asking (D-184): "auto" by default (the CLI's own
        // automatic review of risky commands), "full" (no prompts, no sandbox, D-149) or "safe".
        permissions: opts.allowEdits === true && opts.mode === "agent" ? this.permissionMode(opts) : null,
        fullAccess: opts.allowEdits === true && opts.mode === "agent" && this.fullAccess(opts)
      };
      const ctx = this.baseCtx(attemptSignal, timeoutMs, invokeReq.mode === "agent" ? pythonPathFirst(invokeReq.cwd, this.env) : this.env);
      // What the agent is doing right now (D-364), from its own output, for whoever asked to hear it.
      if (typeof opts.onActivity === "function") ctx.activity = (a) => opts.onActivity({ ...a, target: id });
      const t0 = this.now();
      this.emit("attempt", { requestId, target: id, alias, native: native.resumeId ? "resume" : native.newId ? "new" : "none", contextTokens: compiled.tokens, sessionId: session?.id });
      let result;
      try {
        if (onEvent && adapter.stream) {
          for await (const ev of adapter.stream(invokeReq, ctx)) {
            if (ev.type === "text") { streamed = true; onEvent({ type: "text", delta: ev.delta, target: id }); }
            else if (ev.type === "result") result = ev.result;
          }
          if (!result) throw new GatewayError(`${target.adapter} stream ended without a result`, { code: "EMPTY_OUTPUT" });
        } else {
          result = await adapter.invoke(invokeReq, ctx);
        }
      } catch (error) {
        sem.release();
        ctx.cleanup();
        if (signal.aborted) throw abortError(signal);
        // The agent's process was stopped from outside (Ctrl-C reached it, or it was terminated): the
        // user is stopping, so no other agent is tried (D-216, found for real: a stopped Sonnet turn
        // was taken for a backend error and the next try went to Opus).
        if (/\bexited with code (?:130|143|3221225786|-1073741510)\b/.test(String(error?.message ?? ""))) {
          attempts.push({ target: id, outcome: "error", cls: "cancelled", code: "CANCELLED", reason: "its process was stopped (Ctrl-C or terminated)", latencyMs: this.now() - t0 });
          throw new GatewayError(`${id} was stopped (Ctrl-C or terminated); no other agent was tried`, { code: "CANCELLED", target: id, attempts });
        }
        if (error?.quotaSnapshot) this.recordQuota(target, error.quotaSnapshot);
        const custom = adapter.classifyError?.(error, ctx);
        const c = custom ? { ...classifyError(error, { now: this.now(), cooldowns: this.settings.cooldowns, parseReset: adapter.parseReset }), ...custom } : classifyError(error, { now: this.now(), cooldowns: this.settings.cooldowns, parseReset: adapter.parseReset });
        const message = this.redact(c.message).slice(0, 1000);
        // A limit hit mid-stream is still a limit: cool the target and report it before deciding
        // whether failover is possible (it isn't once text was streamed).
        if (coolsTarget(c.cls) && c.untilMs) this.coolDown(target, caps, c, message);
        attempts.push({ target: id, outcome: "error", cls: c.cls, code: c.code, until: coolsTarget(c.cls) ? c.untilMs : null, parsedReset: c.parsedReset, reason: message.slice(0, 300), hint: c.hint, latencyMs: this.now() - t0 });
        this.ledger({ requestId, target: id, outcome: "error", cls: c.cls, code: c.code, reason: message.slice(0, 300) });
        this.emit("error", { requestId, target: id, alias, slice, cls: c.cls, code: c.code, message: message.slice(0, 300), streamed });
        if (streamed) throw new GatewayError(`${id} failed after streaming had started: ${message}`, { code: "STREAM_INTERRUPTED", target: id, attempts, partialText: error.partialText });
        if (onEvent) onEvent({ type: "attempt", target: id, outcome: "error", cls: c.cls, code: c.code });
        continue;
      }
      sem.release();
      ctx.cleanup();

      // Validate structured output.
      let text = String(result.text ?? "");
      let data;
      let problem = null;
      if (opts.schema || opts.validate?.rules?.length) {
        try {
          data = parseJsonPayload(text, opts.schema ? (d) => !validateSchema(d, opts.schema).length : null);
          text = JSON.stringify(data);
          if (opts.schema) { const errs = validateSchema(data, opts.schema); if (errs.length) problem = { code: "SCHEMA_MISMATCH", msg: errs.slice(0, 5).join("; ") }; }
          if (!problem && opts.validate) { const errs = applyRules(data, opts.validate); if (errs.length) problem = { code: "VALIDATION_FAILED", msg: errs.slice(0, 5).join("; ") }; }
        } catch (e) { problem = { code: "BAD_JSON", msg: e.message }; }
      }
      const usage = { input: Number(result.usage?.input) || compiled.tokens, output: Number(result.usage?.output) || estimateTokens(text, caps.tokenFamily), estimated: !(result.usage?.input > 0) };
      const usd = this.cost(caps, usage);
      if (result.quotaSnapshot) this.recordQuota(target, result.quotaSnapshot);
      if (caps.cost.billing === "metered") this.state.addSpend(target.provider, usd);
      else if (caps.cost.billing === "subscription") this.state.recordUsage(target.provider, usage.input + usage.output);
      if (caps.usageIsPromptOnly && !usage.estimated) this.calibration.observe(id, compiled.tokens, usage.input);
      if (problem) {
        if (streamed) throw new GatewayError(`${id} streamed output that failed validation: ${problem.msg}`, { code: "STREAM_INTERRUPTED", target: id, partialText: text, attempts });
        attempts.push({ target: id, outcome: "error", cls: "bad-output", code: problem.code, reason: problem.msg.slice(0, 300), latencyMs: this.now() - t0 });
        this.ledger({ requestId, target: id, outcome: "error", cls: "bad-output", code: problem.code, reason: problem.msg.slice(0, 300) });
        if (onEvent) onEvent({ type: "attempt", target: id, outcome: "error", cls: "bad-output", code: problem.code });
        continue;
      }
      attempts.push({ target: id, outcome: "ok", latencyMs: this.now() - t0 });

      // Session bookkeeping.
      let handoff;
      if (session) {
        const recs = [];
        const actor = { tool: target.adapter, target: id, model: result.model ?? target.model ?? null };
        if (isSwitch) { handoff = { from: session.lastTarget, to: id, tokens: compiled.tokens }; this.emit("handoff", { requestId, sessionId: session.id, ...handoff }); recs.push({ type: "handoff", from: session.lastTarget, to: id, source: compiled.handoffSource ?? "skeleton", tokens: compiled.tokens }); }
        recs.push({ type: "turn", role: "user", text: req.userRaw });
        recs.push({ type: "turn", role: "assistant", text, actor });
        if (result.nativeId && caps.nativeResume) recs.push({ type: "native", actor: { tool: target.adapter, target: id }, id: result.nativeId, kind: target.adapter === "codex" ? "thread" : target.adapter === "agy" ? "conversation" : "session" });
        if (result.quotaSnapshot) recs.push({ type: "quota", provider: target.provider, source: result.quotaSnapshot.source, allowed: result.quotaSnapshot.allowed, windows: result.quotaSnapshot.windows.map((w) => ({ name: w.name, usedPercent: w.usedPercent, resetsAt: w.resetsAt ? new Date(w.resetsAt).toISOString() : null })) });
        const headerFields = { mode: opts.mode ?? "completion", cwd: opts.mode === "agent" ? invokeReq.cwd : undefined };
        const written = this.sessionStore.appendWith(session.id, headerFields, recs);
        if (!session.meta) session.apply(this.sessionStore.header(session.id, headerFields));
        for (const r of written) session.apply(r);
        if (opts.mode === "agent" || opts.verify) await this.recordWorkspace(session, invokeReq.cwd, result, opts, signal);
        await this.maybeCheckpoint(session, target, caps, result, opts, signal);
      }

      const out = {
        text, data, target: id, model: result.model ?? target.model ?? null, alias, slice, explored: explored && id === targets[0],
        sessionId: session?.id, handoff,
        usage, cost: { usd, basis: caps.cost.billing === "subscription" ? "subscription" : caps.cost.billing === "free" ? "free" : usage.estimated ? "estimated" : "reported", apiUsd: Number.isFinite(result.apiUsd) ? result.apiUsd : caps.cost.billing === "metered" ? usd : null },
        attempts, trace: compiled.trace, latencyMs: this.now() - started, requestId, cached: false
      };
      // Backends without native streaming: the validated answer is emitted as one delta.
      if (onEvent && !streamed) onEvent({ type: "text", delta: text, target: id });
      this.ledger({ requestId, target: id, outcome: "ok", usage, usd });
      this.emit("result", { requestId, target: id, alias, slice, latencyMs: out.latencyMs, usd, sessionId: session?.id, explored: out.explored });
      if (cacheKey) {
        if (this.cache.size >= this.settings.cache.max_entries) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(cacheKey, { expires: this.now() + this.settings.cache.ttl_ms, result: out });
      }
      return out;
    }
    throw this.exhausted(alias ?? model, attempts, requestId);
  }

  recordQuota(target, snapshot) {
    const snap = { ...snapshot, vendor: snapshot.provider, provider: target.provider };
    this.state.recordQuota(snap);
    this.emit("quota", { target: target.id, provider: target.provider, allowed: snap.allowed, windows: snap.windows, source: snap.source });
  }

  coolDown(target, caps, c, message) {
    // Without a connection its other models are no better: each cost another three minutes of retries (D-292).
    const scope = (c.cls === "quota" || c.cls === "auth" || c.code === "NETWORK_UNREACHABLE") && caps.quotaScope === "provider"
      ? Object.values(this.config.targets).filter((t) => t.provider === target.provider).map((t) => t.id)
      : [target.id];
    this.state.setCooldown(scope, { until: c.untilMs, cls: c.cls, code: c.code, reason: message, hint: c.hint, provider: target.provider });
    this.emit("cooldown", { target: target.id, scope, until: c.untilMs, cls: c.cls, code: c.code, parsedReset: c.parsedReset });
  }

  exhausted(name, attempts, requestId) {
    const waits = attempts.map((a) => a.until).filter(Boolean);
    const retryAt = waits.length ? Math.min(...waits) : null;
    const tried = attempts.filter((a) => a.outcome === "error");
    let code = "ALL_TARGETS_COOLING";
    // Sign-in problems, whether hit now or remembered from an earlier call, don't fix themselves by waiting.
    if ((tried.length && tried.every((a) => a.cls === "auth")) || (attempts.length && attempts.every((a) => a.cls === "auth"))) code = "ALL_TARGETS_UNAVAILABLE";
    else if (tried.some((a) => ["bad-output", "other"].includes(a.cls))) code = "ALL_TARGETS_FAILED";
    else if (attempts.length && attempts.every((a) => a.state === "unsupported")) code = "UNSUPPORTED_MODE";
    else if (attempts.length && attempts.every((a) => a.code === "CONTEXT_OVERFLOW")) code = "CONTEXT_OVERFLOW";
    else if (attempts.length && attempts.every((a) => a.cls === "budget")) code = "BUDGET_EXCEEDED";
    const summary = attempts.map((a) => `${a.target}: ${a.outcome === "skipped" ? `skipped (${a.state ?? a.cls})` : `${a.code ?? a.cls}`}`).join("; ");
    return new GatewayError(`no target of "${name}" produced an answer (${summary || "no targets"})`, { code, retryAt, attempts, details: { requestId } });
  }

  nativePlan(session, id, caps) {
    if (!session || !caps.nativeResume) return {};
    const nativeId = session.natives[id];
    if (nativeId && session.lastTarget === id) return { resumeId: nativeId };
    return { newId: randomUUID() };
  }

  /** Project memory for a call: your .clibaton/memory.md, then what the project taught earlier agents. */
  projectMemory(written) {
    let learned = null;
    if (!this.noLessons) { try { learned = lessonsFor(this).render(); } catch { /* unreadable: skip */ } }
    return [written, learned].filter(Boolean).join("\n\n") || null;
  }

  /**
   * The handoff's code map (D-164): files the session touched or named, most-touched first, with
   * their top-level symbols at the current commit. null when it's off, outside a git repo, or when
   * the session touched no files. At most 2% of `budget` (and 800 tokens).
   */
  async codeMapFor(session, { cwd, budget, sections } = {}) {
    if (!this.codeMap || this.settings?.code_map === false || !session?.turns?.length) return null;
    const dir = cwd ?? session.workspace?.root ?? session.meta?.cwd ?? (this.stateDir ? dirname(this.stateDir) : null);
    if (!dir) return null;
    // Only a map of the session's own project: a session continued from another folder would get
    // a map of that folder's files (found for real: a Python project's session mapped to cli-baton's docs).
    // A worktree of the same repository counts as the same project (D-165).
    const origin = session.meta?.cwd ?? session.workspace?.root ?? null;
    if (origin && !(await sameRepository(origin, dir, this.closer.signal))) return null;
    const changed = (session.workspace?.changedFiles ?? []).filter((f) => f.status !== "D").map((f) => f.path);
    const mentions = new Map();
    for (const t of session.turns) for (const m of String(t.text ?? "").matchAll(RE.file)) { const f = m[1].replace(/^\.\//, ""); mentions.set(f, (mentions.get(f) ?? 0) + 1); }
    const named = sections?.files ?? [...mentions.keys()];
    const files = rankFiles({ named, changed, mentions });
    if (!files.length) return null;
    try { return await buildCodeMap({ cwd: dir, files, maxTokens: codeMapTokens(budget) }); } catch { return null; }
  }

  /**
   * The turns a hand-over leaves out (D-359), written whole to <state>/earlier/<session>.md beside it, and the one
   * line that says where they are and what they hold. Without a state folder only the line, with the history
   * command, is given.
   */
  earlierTurnsLine(session, cut, opts = {}) {
    const turns = session.turns.slice(0, cut);
    const tokens = turns.reduce((a, t) => a + (t.tokens ?? estimateTokens(t.text)), 0);
    const what = `Turns 1 to ${cut} of this session (about ${tokens.toLocaleString("en-US")} tokens) are left out here to keep the hand-over short; the structured part above already says what they decided.`;
    if (!this.stateDir || opts.mode !== "agent") return `${what} \`cli-baton hist ${session.id}\` shows each of them.`;
    try {
      const dir = join(this.stateDir, "earlier");
      mkdirSync(dir, { recursive: true });
      const safe = String(session.id).replace(/[^\w.-]/g, "_");
      const file = join(dir, `${safe}.md`);
      writeFileSync(file, turns.map((t, i) => `## Turn ${i + 1} (${t.role})\n${String(t.text ?? "").trim()}\n`).join("\n"));
      const cwd = opts.cwd ?? this.cwd, rel = relative(cwd, file);
      const shown = rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split("\\").join("/") : file;
      return `${what} Their full words are in ${shown}, to look something up.`;
    } catch { return `${what} \`cli-baton hist ${session.id}\` shows each of them.`; }
  }

  async compileFor({ target, caps, req, system, memory, session, native, opts }) {
    const window = caps.contextWindow;
    const reserve = Math.min(opts.maxTokens ?? this.settings.output_reserve_tokens, caps.maxOutput);
    let budget = Math.floor(window * (1 - this.settings.context_safety)) - reserve;
    if (opts.budget?.inputTokens) budget = Math.min(budget, opts.budget.inputTokens);
    budget = Math.floor(budget / this.calibration.factor(target.id));
    const sources = [];
    if (native.resumeId) {
      // The backend's own session already holds system text, memory and history.
      sources.push({ id: "user", kind: "user", text: req.user });
    } else {
      if (system) sources.push({ id: "system", kind: "system", text: system });
      if (memory) sources.push({ id: "memory", kind: "memory", text: memory, pinned: opts.pinMemory ?? false });
      if (session?.turns.length) {
        const sk = buildSkeleton(session, { recentTurns: this.settings.session.recent_turns });
        const cp = session.latestCheckpoint;
        const merged = cp?.sections ? mergeHandoff(sk, cp.sections) : sk;
        // The structured handoff is the densest source: it outranks raw history. The condensed
        // digest of older turns is separate and goes first when the budget is tight.
        // The handoff's last line says how to get any exact earlier turn back (D-175).
        const mcp = hasBatonMcp(target?.adapter, this.env);
        const history = { full: historyLine(session.id, { mcp }), compact: historyLine(session.id, { mcp, compact: true }) };
        const variants = handoffVariants(merged, { from: session.lastTarget, history });
        const handoffText = renderHandoff(merged, { from: session.lastTarget, turns: session.turns.length, earlier: false, history });
        sources.push({ id: "handoff", kind: "handoff", text: handoffText, priority: 95, variants });
        // Pictures, temp files and notes that came with the session (D-304): only an agent that can open files.
        if (opts.mode === "agent" && this.stateDir) {
          const o = { cwd: opts.cwd ?? this.cwd, tool: target?.adapter, mode: await passOnMode({ cwd: opts.cwd ?? this.cwd, env: this.env }) };
          const came = passedOnText(this, session.id, o);
          if (came) sources.push({ id: "passed-on", kind: "handoff", text: came, priority: 94, variants: [passedOnText(this, session.id, { ...o, brief: true })] });
        }
        // Coding handoff: the latest workspace state (plan, failing tests, changed files, commands)
        // right after the handoff; the diff itself is a separate, cuttable source.
        if (session.workspace) {
          const ws = session.workspace;
          sources.push({ id: "workspace", kind: "handoff", text: renderWorkspace(ws, { diff: false }), priority: 93, variants: [renderWorkspace({ ...ws, commands: undefined }, { diff: false }), renderWorkspace({ todos: ws.todos, tests: ws.tests }, { diff: false })] });
          if (ws.diff) sources.push({ id: "workspace-diff", kind: "file", title: "current diff (git diff HEAD)", text: ws.diff, priority: 75, shrink: ["truncate-middle"] });
        }
        // A code map of the files the session touched or named, within 2% of the budget (D-164).
        const map = await this.codeMapFor(session, { cwd: opts.cwd, budget, sections: merged });
        if (map) sources.push({ id: "code-map", kind: "handoff", text: map, priority: 90 });
        const digest = renderEarlier(merged);
        if (digest) sources.push({ id: "handoff-earlier", kind: "handoff", text: digest, priority: 45, shrink: ["tail"] });
        for (const n of session.notes.filter((x) => x.pinned)) sources.push({ id: `note-${n.ts}`, kind: "note", text: `${n.kind}: ${n.text}`, pinned: true });
        const recent = this.settings.session.recent_turns;
        const said = session.turns.findIndex((t) => t.role === "user");
        // The raw turns get a budget (D-359): measured for real, they were nearly all of a long hand-over.
        const { keep, cut } = rawTurnsToKeep(session.turns);
        if (cut > 0) {
          const line = this.earlierTurnsLine(session, cut, opts);
          if (line) sources.push({ id: "turns-earlier", kind: "handoff", text: line, priority: 92 });
          // Every request of the person's: those the structured part doesn't hold, even at its shortest, go whole.
          const missing = requestsNotHeld(session.turns, cut, keep, variants.at(-1) ?? handoffText);
          if (missing.length) sources.push({ id: "requests-earlier", kind: "handoff", text: `Earlier requests from the person that the part above doesn't hold, one line each:\n${missing.join("\n")}`, pinned: true });
        }
        session.turns.forEach((t, i) => {
          if (!keep.has(i)) return;
          // A stand-in for Codex's encrypted summary repeats turns the session already has when the
          // rollout held them: then it costs tokens and adds nothing (D-176).
          if (t.compaction && String(t.compaction).startsWith("codex") && said >= 0 && said < i) return;
          const isRecent = i >= session.turns.length - recent;
          const ss = splitSentences(t.text);
          sources.push({ id: `turn-${i}`, kind: "history", role: t.role, text: t.text, recency: i, priority: isRecent ? 70 : 30, summary: ss.length > 2 ? `${ss[0]} … ${ss[ss.length - 1]}` : undefined });
        });
      }
      for (const s of opts.context ?? []) sources.push(s);
      for (const [i, m] of req.history.entries()) sources.push({ id: `msg-${i}`, kind: "history", role: m.role, text: m.content, recency: i, priority: 60 });
      sources.push({ id: "user", kind: "user", text: req.user });
    }
    const compiled = await compileContext({ sources, budget, family: caps.tokenFamily });
    if (session?.latestCheckpoint && !native.resumeId) compiled.handoffSource = "checkpoint";
    return compiled;
  }

  /**
   * How much an editing turn may do without asking (D-184), first of: the call's `permissions`
   * (or `fullAccess`: true is "full", false is "safe"), CLI_BATON_PERMISSIONS, the `permissions`
   * setting, else "auto".
   *  - auto: the CLI decides per command (Claude Code's auto mode, Codex's automatic review in its
   *    workspace-write sandbox); where a CLI has no such mode, the same as safe.
   *  - full: no permission prompts, no sandbox, any command (D-149).
   *  - safe: edits, the project's tests and read-only git.
   */
  permissionMode(opts = {}) {
    const pick = (v) => { const m = String(v ?? "").trim().toLowerCase(); return PERMISSION_MODES.includes(m) ? m : null; };
    if (pick(opts.permissions)) return pick(opts.permissions);
    if (opts.fullAccess != null) return opts.fullAccess === true ? "full" : "safe";
    return pick(this.env.CLI_BATON_PERMISSIONS) ?? pick(this.permissionSetting) ?? "auto";
  }

  /**
   * What each configured CLI really runs editing turns with (D-188): the mode asked for, except that
   * a Claude Code or Codex too old for auto mode runs safe. Probes with --version/--help only
   * (cached per executable), no model calls. [{ adapter, targets, version, mode, label, fellBack }]
   */
  async permissionModes(opts = {}) {
    const requested = this.permissionMode(opts);
    const ctx = this.baseCtx(this.closer.signal, 30000);
    const out = [], seen = new Set();
    try {
      for (const t of Object.values(this.config.targets)) {
        const a = this.adapters.get(t.adapter);
        const key = `${t.adapter}|${t.bin ?? ""}`;
        if (!a || seen.has(key)) continue;
        seen.add(key);
        let p = null;
        if (a.probe && AUTO_CLIS.has(a.id)) { try { p = await a.probe(ctx, t); } catch { p = null; } }
        out.push({ adapter: a.id, targets: Object.values(this.config.targets).filter((x) => x.adapter === a.id).map((x) => x.id), version: p?.version ?? null, ...effectivePermissions(requested, a.id, p?.features?.autoMode ?? null) });
      }
    } finally { ctx.cleanup(); }
    return out;
  }

  /** Whether an editing turn runs with full access (no prompts, no sandbox): only in "full" mode. */
  fullAccess(opts = {}) {
    return this.permissionMode(opts) === "full";
  }

  /** After an agent turn: git state, the agent's plan and commands, and the user's verify command. */
  async recordWorkspace(session, cwd, result, opts, signal) {
    try {
      const gitState = await captureGit(cwd, { signal });
      const tests = opts.verify ? await runVerify(opts.verify, cwd, { signal, env: this.env, timeoutMs: opts.verifyTimeoutMs }) : null;
      // Tags the result with the caller's id for this run (relay: one per turn), so a caller can
      // tell this turn's result from an earlier one still in the merged workspace state.
      if (tests && opts.verifyRunId) tests.runId = String(opts.verifyRunId);
      const prev = session.workspace ?? {};
      const rec = workspaceRecord({ git: gitState, todos: result.todos ?? prev.todos, commands: result.commands, fileChanges: result.fileChanges, tests });
      if (Object.keys(rec).length <= 1) return;
      const written = this.sessionStore.append(session.id, rec);
      for (const r of written) session.apply(r);
      if (tests) this.emit("verify", { sessionId: session.id, command: tests.command, passed: tests.passed, failed: tests.failed, exitCode: tests.exitCode });
    } catch (e) { this.log.warn(`workspace capture failed: ${this.redact(e.message)}`); }
  }

  async workspaceState(cwd) {
    const run = (args) => runProcess({ bin: "git", args, cwd, timeoutMs: 10000, signal: this.closer.signal }).then((r) => (r.code === 0 ? r.stdout.trim() : ""), () => "");
    const [status, stat] = await Promise.all([run(["status", "--porcelain=v1", "-uall"]), run(["diff", "--stat", "HEAD"])]);
    const lines = [];
    if (status) lines.push(`git status:\n${status.split("\n").slice(0, 60).join("\n")}`);
    if (stat) lines.push(`diff --stat:\n${stat.split("\n").slice(-40).join("\n")}`);
    return lines.join("\n\n") || undefined;
  }

  // Pre-wall checkpoint: when a backend signals it is near a limit (or this provider usually walls
  // about now), ask it for an enriched handoff while it still has the context.
  async maybeCheckpoint(session, target, caps, result, opts, signal) {
    const pressure = this.state.wallPressure(target.provider);
    const window = (session.turns.reduce((a, t) => a + (t.tokens ?? t.tokensEst ?? 0), 0)) / caps.contextWindow;
    const reason = result.quota ? `${result.quota.level}: ${result.quota.reason}` : pressure != null && pressure >= 0.85 ? `usage at ${(pressure * 100).toFixed(0)}% of where this provider usually hits its wall` : window >= 0.7 ? `session uses ${(window * 100).toFixed(0)}% of ${target.id}'s context window` : null;
    if (!reason || opts.checkpoint === false || this.settings.session.enrich === false) return;
    const last = session.latestCheckpoint;
    if (last && session.turns.length - (last.turns ?? 0) < this.settings.session.checkpoint_every_turns) return;
    this.emit("checkpoint", { sessionId: session.id, target: target.id, reason });
    try {
      const sections = await this.enrich(session, `@${target.id}`, signal);
      const rec = { type: "checkpoint", target: target.id, reason, sections, turns: session.turns.length };
      this.sessionStore.append(session.id, rec);
      session.apply(rec);
    } catch (e) {
      this.log.warn(`checkpoint on ${target.id} failed: ${e.message}`);
    }
  }

  // Model enrichment of the handoff: a structured call (no session) with the transcript.
  async enrich(session, model, signal) {
    const transcript = session.turns.map((t) => `${t.role === "assistant" ? "Assistant" : "User"}: ${t.text}`).join("\n\n");
    const r = await this.run(model, enrichmentPrompt(transcript), { schema: HANDOFF_SCHEMA, signal, checkpoint: false, cache: false });
    return r.data;
  }

  costEstimate(caps, inTokens, outTokens) {
    if (caps.cost.billing !== "metered") return 0;
    return (inTokens * (caps.cost.inputPerM ?? 0) + outTokens * (caps.cost.outputPerM ?? 0)) / 1e6;
  }
  cost(caps, usage) { return this.costEstimate(caps, usage.input, usage.output); }

  cacheKeyFor(model, req, system, opts, session) {
    const enabled = this.settings.cache.enabled && !session && opts.mode !== "agent" && (opts.cache ?? opts.temperature === 0);
    if (!enabled) return null;
    return createHash("sha256").update(JSON.stringify([model, req, system, opts.schema ?? null, opts.validate ?? null, opts.temperature ?? null, opts.maxTokens ?? null, opts.context ?? null])).digest("hex");
  }

  ledger(row) {
    if (!this.settings.ledger || !this.stateDir) return;
    try {
      mkdirSync(this.stateDir, { recursive: true });
      appendFileSync(join(this.stateDir, "ledger.jsonl"), JSON.stringify(redactDeep({ ts: this.now(), ...row }, this.redact)) + "\n");
    } catch (e) { this.log.warn(`ledger write failed: ${e.message}`); }
  }

  // ---------------- sessions API ----------------
  sessionApi() {
    const store = this.sessionStore;
    return {
      get: (id) => (store.exists(id) ? store.load(id).toJSON() : null),
      list: () => store.list(),
      delete: (id) => { checkSessionId(id); forgetPassedOn(this.stateDir, id); return store.delete(id); },
      note: (id, note) => {
        checkSessionId(id);
        if (!note || !NOTE_KINDS.includes(note.kind) || typeof note.text !== "string" || !note.text.trim()) {
          throw new GatewayError(`note needs kind (${NOTE_KINDS.join(", ")}) and non-empty text`, { code: "INVALID_REQUEST" });
        }
        store.append(id, { type: "note", kind: note.kind, text: note.text.trim(), pinned: note.pinned ?? true });
      },
      handoff: async (id, { enrich = false, model, signal, cwd, budget = HANDOFF_FILE_BUDGET, tool } = {}) => {
        const s = store.load(id);
        let sections = buildSkeleton(s, { recentTurns: this.settings.session.recent_turns });
        if (s.latestCheckpoint?.sections) sections = mergeHandoff(sections, s.latestCheckpoint.sections);
        if (enrich) sections = mergeHandoff(sections, await this.enrich(s, model ?? this.settings.session.summarizer ?? (this.config.aliases.cheap ? "cheap" : Object.keys(this.config.aliases)[0]), signal));
        const map = await this.codeMapFor(s, { cwd, budget, sections });
        if (map) sections = { ...sections, codeMap: map };
        const came = passedOnText(this, id, { cwd, tool, mode: await passOnMode({ cwd: cwd ?? this.cwd, env: this.env }) });
        const text = renderHandoff(sections, { from: s.lastTarget, turns: s.turns.length, history: historyLine(s.id, { mcp: hasBatonMcp(tool, this.env) }) });
        return { sections, text: came ? `${text}\n${came}` : text };
      },
      /** Raw stored records (as written). */
      records: (id) => store.records(id),
      /** A conforming cli-baton/session/1 file. stripPaths drops absolute paths for sharing. */
      export: (id, { stripPaths = false } = {}) => {
        if (!store.exists(id)) throw new GatewayError(`no session ${id}`, { code: "INVALID_REQUEST" });
        const toolOf = (t) => this.config.targets[t]?.adapter ?? t;
        return exportSession(store.records(id), { id, stripPaths, toolOf, now: this.now() });
      },
      /**
       * Imports a session: a cli-baton/session/1 file, or a tool's own log with from: "claude" |
       * "codex" | "gemini" | "opencode" | "pi" (converted). Validated before anything is written. Returns { id, records, warnings }.
       */
      import: (text, { id, from, needsTurns = false } = {}) => {
        const records = from === "claude" ? fromClaudeCode(text, { id }) : from === "codex" ? fromCodexRollout(text, { id })
          : from === "pi" ? fromPiSession(text, { id }) : from === "opencode" ? fromOpenCodeExport(text, { id }) : from === "gemini" ? fromGeminiSession(text, { id })
            : parseSessionText(text).map((r) => upgradeRecord(r));
        // Any text file became an "imported" session with nothing in it (D-286). `sessions import` asks for
        // this; a pickup says itself, in its own words, that a session holds no request.
        if (needsTurns && !records.some((r) => r?.type && r.type !== "session")) throw new GatewayError("there is no conversation in that file", { code: "INVALID_REQUEST", hint: from == null ? "For an agent's own log, say whose it is: --from claude, codex, gemini, opencode or pi." : `It doesn't look like a log of ${from}.` });
        if (from == null && records[0]?.type !== "session") records.unshift({ type: "session", spec: SPEC_ID, id: id ?? "imported", created: records.find((r) => r.ts)?.ts ?? new Date(this.now()).toISOString() });
        const v = validateSession(records);
        if (!v.ok) throw new GatewayError(`not a valid ${SPEC_ID} session: ${v.errors.slice(0, 3).map((e) => `line ${e.line}: ${e.message}`).join("; ")}`, { code: "INVALID_REQUEST", details: v.errors });
        const sid = checkSessionId(id ?? records[0].id);
        const n = store.importRecords(sid, records);
        const damaged = records.damagedLines ?? [];
        const warnings = damaged.length ? [...v.warnings, `${many(damaged.length, "damaged line")} of the ${{ claude: "Claude Code", codex: "Codex", pi: "Pi", gemini: "Gemini CLI" }[from] ?? from} log were read past (line${damaged.length === 1 ? "" : "s"} ${damaged.slice(0, 5).join(", ")}${damaged.length > 5 ? ", …" : ""}); the log itself was not changed`] : v.warnings;
        // Records of a kind the import doesn't know were skipped: said once, with their names (D-163).
        const unknown = records.unknownRecords ?? { count: 0, types: [] };
        if (unknown.count) warnings.push(unknownNote(unknown));
        return { id: sid, records: n, warnings, damagedLines: damaged.length, unknownRecords: unknown };
      }
    };
  }
}

/** Whether two folders hold the same project: one repository (a worktree counts), or clones sharing their first commit. */
async function sameRepository(a, b, signal) {
  if (resolve(a).toLowerCase() === resolve(b).toLowerCase()) return true;
  const common = async (d) => {
    if (!existsSync(d)) return null;
    const r = await runProcess({ bin: "git", args: ["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd: d, timeoutMs: 15000, signal }).catch(() => null);
    return r?.code === 0 ? resolve(String(r.stdout).trim()).replace(/[\\/]+$/, "").toLowerCase() : null;
  };
  const [x, y] = await Promise.all([common(a), common(b)]);
  if (!x || !y) return false;
  if (x === y) return true;
  // Two clones of one project share their first commit.
  const roots = async (d) => {
    const r = await runProcess({ bin: "git", args: ["rev-list", "--max-parents=0", "HEAD"], cwd: d, timeoutMs: 15000, signal }).catch(() => null);
    return r?.code === 0 ? String(r.stdout).trim().split(/\s+/).filter(Boolean) : [];
  };
  const [ra, rb] = await Promise.all([roots(a), roots(b)]);
  return ra.some((h) => rb.includes(h));
}

function normalizeInput(input) {
  if (typeof input === "string") return { system: "", history: [], user: input, userRaw: input };
  const messages = Array.isArray(input) ? input : input?.messages;
  if (!Array.isArray(messages) || !messages.length) throw new GatewayError("input must be a string, a non-empty message array, or { messages }", { code: "INVALID_REQUEST" });
  for (const m of messages) if (!m || !["system", "user", "assistant"].includes(m.role)) throw new GatewayError("each message needs role system, user or assistant", { code: "INVALID_REQUEST" });
  const system = messages.filter((m) => m.role === "system").map((m) => contentText(m.content)).join("\n\n");
  const rest = messages.filter((m) => m.role !== "system");
  const last = rest[rest.length - 1];
  if (!last || last.role !== "user") throw new GatewayError("the last message must be from the user", { code: "INVALID_REQUEST" });
  const user = contentText(last.content);
  return { system, history: rest.slice(0, -1).map((m) => ({ role: m.role, content: contentText(m.content) })), user, userRaw: user };
}

function validateOptions(o) {
  const bad = (m) => { throw new GatewayError(m, { code: "INVALID_REQUEST" }); };
  if (o == null || typeof o !== "object") bad("options must be an object");
  if (o.schema != null) { try { compileSchema(o.schema); } catch (e) { throw new GatewayError(`invalid JSON schema: ${e.message}`, { code: "INVALID_SCHEMA" }); } }
  if (o.validate != null && (!Array.isArray(o.validate.rules))) bad("validate must be { rules: [...] }");
  if (o.timeoutMs != null && !(Number.isInteger(o.timeoutMs) && o.timeoutMs > 0)) bad("timeoutMs must be a positive integer");
  if (o.maxTokens != null && !(Number.isInteger(o.maxTokens) && o.maxTokens > 0)) bad("maxTokens must be a positive integer");
  if (o.temperature != null && !(o.temperature >= 0 && o.temperature <= 2)) bad("temperature must be between 0 and 2");
  if (o.mode != null && !["completion", "agent"].includes(o.mode)) bad('mode must be "completion" or "agent"');
  if (o.allowEdits != null && typeof o.allowEdits !== "boolean") bad("allowEdits must be a boolean");
  if (o.fullAccess != null && typeof o.fullAccess !== "boolean") bad("fullAccess must be a boolean");
  if (o.permissions != null && !PERMISSION_MODES.includes(String(o.permissions).toLowerCase())) bad(`permissions must be one of ${PERMISSION_MODES.join(", ")}`);
  if (o.budget != null && (typeof o.budget !== "object" || Object.values(o.budget).some((v) => !(typeof v === "number" && v >= 0)))) bad("budget values must be non-negative numbers");
  if (o.context != null && !Array.isArray(o.context)) bad("context must be an array of sources");
  if (o.verify != null && (typeof o.verify !== "string" || !o.verify.trim())) bad('verify must be a command string, e.g. "npm test"');
}

function throwIfAborted(signal) { if (signal.aborted) throw abortError(signal); }
function abortError(signal) {
  const r = signal.reason;
  return r instanceof GatewayError ? r : new GatewayError("cancelled by the caller", { code: "CANCELLED", cause: r });
}

export { ERROR_CODES, DEFAULTS };
