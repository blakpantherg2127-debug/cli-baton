// What cli-baton learns from its own results (D-178): self-supervised, local, no model training.
//
// Each relay leaves one small outcome record: what kind of task it was, which agent and model tier
// did each turn, which brief they got, how many turns it took, whether it ended verified, what it
// cost by part, and later whether its branch was merged. Merged is the strongest signal there is:
// the user kept the work. From those records come three choices:
// - routing: which (agent, model tier) starts a kind of task, by Thompson sampling over Beta
//   posteriors with a cost penalty, starting from today's defaults so a new user gets the same
//   behaviour as before until there is evidence;
// - the brief: lean, standard, or standard with a reading of the goal, by the same method;
// - checker trust: a checker that raises false alarms, or writes a sentence where a command
//   belongs, moves later in the order.
// Reward never comes from "the checker said yes" alone, or cli-baton would learn to please the
// checker. Everything stays in one file in the machine's shared state folder; nothing leaves it.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { runProcess, findExecutable } from "./process.js";
import { refsStamp } from "./git-stamp.js";
import { statSync as statFile } from "node:fs";
/** A file's time, size and id, or null when it is missing. */
const fileStamp = (f) => { try { const s = statFile(f); return `${s.mtimeMs}|${s.size}|${s.ino}`; } catch { return null; } };

export const MAX_OUTCOMES = 300;
/** A record with no merge after this long counts as not merged. */
export const MERGE_WINDOW_MS = 14 * 86400000;
/** Exploring: at most one relay in this many, and only on small tasks. */
export const EXPLORE_EVERY = 5;
/** Below this many relays of a kind, what was learned is shown as too few to be sure. */
export const FEW = 10;
const COST_WEIGHT = 0.25;   // reward lost per dollar at API prices
const TURN_WEIGHT = 0.03;   // reward lost per turn

// ---------------------------------------------------------------- seeded random numbers

/** A small seeded generator (mulberry32): the same seed gives the same choices, for tests. */
export function seeded(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rng) {
  let u = 0; while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}
/** A Gamma(k, 1) sample (Marsaglia and Tsang). */
function gamma(k, rng) {
  if (k < 1) return gamma(k + 1, rng) * Math.pow(rng() || 1e-12, 1 / k);
  const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do { x = normal(rng); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
/** A Beta(a, b) sample. */
export function betaSample(a, b, rng) { const x = gamma(a, rng), y = gamma(b, rng); return x / (x + y); }

// ---------------------------------------------------------------- outcomes and their reward

const DONE_CLAIM = /\b(?:task (?:is )?(?:done|complete)|(?:is|are|now) (?:done|complete|finished)|all (?:the )?(?:tests|checks) (?:now )?pass|everything (?:passes|is done|works))\b/i;
/** Whether an agent's final message says the task is finished. */
export function claimsDone(text) { return DONE_CLAIM.test(String(text ?? "").slice(-600)); }

/**
 * One relay's outcome record, from its state. `arms` names each turn's (agent, tier); `tierOf`
 * and `adapterOf` read the gateway's config.
 */
export function outcomeOf(st, { adapterOf = (t) => t, tierOf = () => null, now = Date.now(), repo = null } = {}) {
  const part = (p) => ({ tokens: p ? (p.input ?? 0) + (p.output ?? 0) : 0, apiUsd: p?.apiUsd ?? 0 });
  const turns = st.turns ?? [];
  const arms = turns.map((t) => armOf(adapterOf(t.target), tierOf(t.target)));
  const verified = st.status === "done" && st.verification?.ok !== false;
  return {
    id: String(st.id ?? st.branch ?? st.sessionId ?? now), at: st.endedAt ?? now, kind: st.kind ?? "other/any", small: Boolean(st.small),
    repo: repo ?? st.repo ?? null, branch: st.branch ?? null, into: st.into ?? null, base: st.base ?? null, head: turns.at(-1)?.head ?? null, pr: st.pr?.url ?? null,
    arms, first: arms[0] ?? null, brief: st.brief?.variant ?? null, explored: Boolean(st.route?.explored),
    turns: turns.length, status: st.status, verified, firstTurnDone: verified && turns.length === 1,
    rollbacks: (st.rollbacks ?? []).length, falseDone: turns.map((t, i) => (t.falseDone ? arms[i] : null)).filter(Boolean),
    falseAlarms: st.falseAlarms ?? {},
    spend: { work: part(st.spentBy?.work), checks: part(st.spentBy?.checks), brief: part(st.spentBy?.brief) },
    apiUsd: st.spent?.apiUsd ?? 0,
    merged: null, resolvedAt: null
  };
}

export const armOf = (agent, tier) => `${agent}${tier ? `:${tier}` : ""}`;

/**
 * A relay's reward, -1..1. Verified and merged is strongly positive, verified but not merged weak
 * (not yet decided: a little more), a done claim the checks disproved strongly negative; cost in
 * API-price dollars and turns is subtracted. "The checker said yes" alone earns nothing.
 */
export function rewardOf(rec, now = Date.now()) {
  let r;
  if (rec.falseDone?.length && !rec.verified) r = -1;
  else if (rec.verified && rec.merged === true) r = 1;
  else if (rec.verified && rec.merged === false) r = 0.1;
  else if (rec.verified) r = now - rec.at > MERGE_WINDOW_MS ? 0.1 : 0.3;
  else r = 0;
  r -= COST_WEIGHT * Math.min(4, rec.apiUsd || 0) + TURN_WEIGHT * Math.min(20, rec.turns || 0);
  return Math.max(-1, Math.min(1, r));
}
/** A reward as a success probability for a Beta update. */
const prob = (r) => (r + 1) / 2;

// ---------------------------------------------------------------- the learner

export class Learner {
  /** @param {{file?: string|null, rng?: () => number, now?: () => number}} o  no file: in memory */
  constructor({ file = null, rng = Math.random, now = Date.now } = {}) {
    this.file = file; this.rng = rng; this.now = now;
    this.mem = blankState();
  }
  read() {
    if (!this.file) return this.mem;
    // Read again only when the file changed: the open app asks at every refresh (found measuring it).
    const stamp = fileStamp(this.file);
    if (stamp && this.kept?.stamp === stamp) return structuredClone(this.kept.d);
    try { const d = JSON.parse(readFileSync(this.file, "utf8")); if (d?.version === 1) { const v = { ...blankState(), ...d }; this.kept = { stamp, d: v }; return structuredClone(v); } } catch { /* missing or unreadable */ }
    return blankState();
  }
  write(d) {
    d.outcomes = d.outcomes.slice(-MAX_OUTCOMES);
    if (!this.file) { this.mem = d; return; }
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(d));
    try { renameSync(tmp, this.file); } catch { writeFileSync(this.file, JSON.stringify(d)); rmSync(tmp, { force: true }); }
  }
  reset() { this.write(blankState()); }

  /** Adds (or replaces, by id) one relay's outcome. */
  addOutcome(rec) {
    const d = this.read();
    d.outcomes = [...d.outcomes.filter((o) => o.id !== rec.id), rec];
    this.write(d);
  }
  outcomes() { return this.read().outcomes; }
  /** Applies merge results: [{ id, merged, resolvedAt }]. */
  resolve(results) {
    if (!results.length) return;
    const d = this.read();
    for (const r of results) { const o = d.outcomes.find((x) => x.id === r.id); if (o) { o.merged = r.merged; o.resolvedAt = r.resolvedAt; } }
    this.write(d);
  }

  /** Each arm's posterior for a kind of task: { arm: { a, b, n, cost } } (relays it started, plus its false dones). */
  armStats(kind) {
    const out = {};
    const now = this.now();
    for (const o of this.read().outcomes) {
      if (o.kind !== kind || !o.first) continue;
      const s = (out[o.first] ??= { a: 0, b: 0, n: 0, cost: 0 });
      const p = prob(rewardOf(o, now));
      s.a += p; s.b += 1 - p; s.n++; s.cost += o.apiUsd || 0;
      // A done claim the checks disproved counts against the arm that made it, whoever started.
      for (const arm of o.falseDone ?? []) (out[arm] ??= { a: 0, b: 0, n: 0, cost: 0 }).b += 1;
    }
    for (const s of Object.values(out)) s.cost = s.n ? s.cost / s.n : 0;
    return out;
  }

  /** Relays decided since the last one that explored. */
  get sinceExplore() { return this.read().sinceExplore ?? 0; }
  noteRoute(explored) { const d = this.read(); d.sinceExplore = explored ? 0 : (d.sinceExplore ?? 0) + 1; this.write(d); }

  /**
   * Orders candidates ({ target, arm, tier }, in today's default order) for a kind of task.
   * With no evidence for the kind, the default order stands. With evidence, by posterior mean less
   * a cost penalty; on a small task, at most one relay in EXPLORE_EVERY samples the posteriors
   * instead (Thompson sampling), and never onto the best tier unless `preferBest`.
   * Returns { order, explored, reason }.
   */
  route(kind, candidates, { small = false, preferBest = false } = {}) {
    const stats = this.armStats(kind);
    const seen = candidates.filter((c) => stats[c.arm]?.n);
    if (!seen.length) return { order: candidates.map((c) => c.target), explored: false, reason: null };
    const explore = small && this.sinceExplore >= EXPLORE_EVERY - 1;
    const prior = (i) => ({ a: 1 + Math.max(0, candidates.length - i) * 0.5, b: 1.5 }); // earlier default places start ahead
    const scored = candidates.map((c, i) => {
      const s = stats[c.arm] ?? { a: 0, b: 0, n: 0, cost: 0 };
      const a = prior(i).a + s.a, b = prior(i).b + s.b;
      const banned = explore && c.tier === "best" && !preferBest;
      // The most expensive model is never moved first on no relays of its own (D-216, found for real:
      // Opus went first on "did best (0 relays)" after the arms with a record scored lower).
      const untriedBest = !s.n && c.tier === "best" && !preferBest ? 1 : 0;
      const value = (explore && !banned ? betaSample(a, b, this.rng) : a / (a + b)) - COST_WEIGHT * 0.5 * s.cost - untriedBest;
      return { ...c, i, value, n: s.n };
    });
    const order = [...scored].sort((x, y) => y.value - x.value || x.i - y.i);
    // Exploring may not put the best tier first; a sample can't buy the most expensive model.
    if (explore && !preferBest && order[0].tier === "best") { const k = order.findIndex((c) => c.tier !== "best"); if (k > 0) order.unshift(...order.splice(k, 1)); }
    const changed = order[0].target !== candidates[0].target;
    const was = scored.find((c) => c.target === candidates[0].target);
    const rel = (n) => `${n} relay${n === 1 ? "" : "s"}`;
    const reason = !changed ? null
      // Found for real: "learned: claude:balanced tried for this kind of task (0 relays)". Exploring
      // isn't something learned; say it's a try, and on what (D-216).
      : explore ? (order[0].n ? `trying ${order[0].arm} again on ${kind} to compare (${rel(order[0].n)} so far)` : `trying ${order[0].arm} on ${kind} to learn how it does (no relays yet)`)
      // Moved ahead without a record of its own: say why, which is the first choice's record (D-216).
      : order[0].n ? `learned: ${order[0].arm} did best on ${kind} (${rel(order[0].n)})`
      : `learned: ${was?.arm ?? candidates[0].arm} did poorly on ${kind} (${rel(was?.n ?? 0)}), so ${order[0].arm} goes first`;
    return { order: order.map((c) => c.target), explored: explore && changed, reason };
  }

  /** The brief variant for a kind of task: options in default order; null keeps the default. */
  briefVariant(kind, options, { small = false } = {}) {
    const st = {};
    for (const o of this.read().outcomes) {
      if (o.kind !== kind || !o.brief || !options.includes(o.brief)) continue;
      const s = (st[o.brief] ??= { a: 0, b: 0, n: 0 });
      // Rewarded by a verified done on the first turn, less the tokens it took.
      const tokens = (o.spend?.work?.tokens ?? 0) + (o.spend?.brief?.tokens ?? 0);
      const p = Math.max(0, Math.min(1, (o.firstTurnDone ? 1 : 0) - Math.min(0.3, tokens / 1e6)));
      s.a += p; s.b += 1 - p; s.n++;
    }
    if (!Object.keys(st).length) return { variant: options[0], explored: false };
    const explore = small && this.sinceExplore >= EXPLORE_EVERY - 1;
    const scored = options.map((v, i) => { const s = st[v] ?? { a: 0, b: 0 }; const a = 1 + (options.length - i) * 0.5 + s.a, b = 1.5 + s.b; return { v, i, value: explore ? betaSample(a, b, this.rng) : a / (a + b) }; });
    scored.sort((x, y) => y.value - x.value || x.i - y.i);
    return { variant: scored[0].v, explored: explore && scored[0].v !== options[0] };
  }

  // ------------------------------------------------------------ checker trust

  /** Records what a checker did: "good" (a verdict that held), "falseAlarm", or "badCommand". */
  noteChecker(id, what, n = 1) {
    if (!id || !["good", "falseAlarm", "badCommand"].includes(what)) return;
    const d = this.read();
    const c = (d.checkers[id] ??= { good: 0, falseAlarm: 0, badCommand: 0 });
    c[what] += n;
    this.write(d);
  }
  /** A checker's trust, 0..1 (a Beta mean that starts at ½), and how many things it is based on. */
  trust(id) {
    const c = this.read().checkers[id] ?? { good: 0, falseAlarm: 0, badCommand: 0 };
    const bad = c.falseAlarm + c.badCommand;
    return { trust: (1 + c.good) / (2 + c.good + bad), n: c.good + bad, ...c };
  }
  /** Low-trust checkers (at least 3 things known, trust under ½) go after the others, keeping order. */
  orderCheckers(ids) {
    const low = (id) => { const t = this.trust(id); return t.n >= 3 && t.trust < 0.5; };
    return [...ids.filter((id) => !low(id)), ...ids.filter(low)];
  }

  // ------------------------------------------------------------ what was learned, for people

  summary() {
    const d = this.read();
    const kinds = [...new Set(d.outcomes.map((o) => o.kind))].sort();
    const rows = kinds.map((kind) => {
      const os = d.outcomes.filter((o) => o.kind === kind);
      const stats = this.armStats(kind);
      const best = Object.entries(stats).filter(([, s]) => s.n).map(([arm, s]) => ({ arm, mean: (1 + s.a) / (2 + s.a + s.b), n: s.n })).sort((a, b) => b.mean - a.mean)[0] ?? null;
      const briefs = {};
      for (const o of os) if (o.brief) { const b = (briefs[o.brief] ??= { relays: 0, firstTurnDone: 0 }); b.relays++; if (o.firstTurnDone) b.firstTurnDone++; }
      return { kind, relays: os.length, merged: os.filter((o) => o.merged === true).length, verified: os.filter((o) => o.verified).length, best, briefs, few: os.length < FEW };
    });
    const checkers = Object.keys(d.checkers).sort().map((id) => ({ id, ...this.trust(id) }));
    return { relays: d.outcomes.length, kinds: rows, checkers };
  }
}

// Exploring starts only after EXPLORE_EVERY - 1 relays that didn't.
function blankState() { return { version: 1, outcomes: [], checkers: {}, sinceExplore: 0 }; }

/** The gateway's learner: in the shared state folder, or in memory when there is none. */
export function learnerFor(gw) {
  if (!gw._learner) gw._learner = new Learner({ file: gw.state?.dir ? join(gw.state.dir, "learned.json") : null });
  return gw._learner;
}

/** Plain-text view of what was learned, for `cli-baton learn --show`. */
export function describeLearned(s) {
  if (!s.relays && !s.checkers.length) return "Nothing learned yet: cli-baton learns from relays as they finish (and whether you merge their branches).";
  const out = [s.relays ? `From ${s.relays} relay${s.relays === 1 ? "" : "s"} on this machine:` : "No relay has finished here yet."];
  for (const k of s.kinds) {
    const few = k.few ? ` (${k.relays} relay${k.relays === 1 ? "" : "s"}: too few to be sure)` : "";
    out.push(`  ${k.kind}: ${k.verified} verified, ${k.merged} merged${few}`);
    if (k.best) out.push(`    best start so far: ${k.best.arm} (${Math.round(k.best.mean * 100)}% over ${k.best.n})`);
    for (const [v, b] of Object.entries(k.briefs)) out.push(`    brief ${v}: done on the first turn in ${b.firstTurnDone} of ${b.relays}`);
  }
  if (s.checkers.length) {
    out.push("Checkers:");
    for (const c of s.checkers) out.push(`  ${c.id}: trust ${Math.round(c.trust * 100)}% (${c.good} held, ${c.falseAlarm} false alarm${c.falseAlarm === 1 ? "" : "s"}, ${c.badCommand} sentence${c.badCommand === 1 ? "" : "s"} where a command belongs)${c.n < 3 ? ", too few to be sure" : ""}`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- merge detection

/**
 * Whether finished relays' branches were merged. For each record not yet decided: merged when the
 * branch's last commit is in the target branch, or when a commit on the target since the relay has
 * the same patch-id as the branch's whole change (a squash merge); with `gh`, a --pr relay's pull
 * request state decides. No merge after 14 days, or the branch deleted unmerged: not merged.
 * `git(cwd, args, input)` and `gh(args)` resolve to { ok, out }. Returns [{ id, merged, resolvedAt }].
 */
export async function detectMerges(records, { git, gh = null, now = Date.now(), repo = null } = {}) {
  const out = [];
  for (const r of records) {
    if (r.merged != null || !r.verified || !r.repo || !r.branch) continue;
    if (repo && r.repo !== repo) continue;
    let merged = null;
    if (r.pr && gh) {
      const v = await gh(["pr", "view", r.pr, "--json", "state"]).catch(() => null);
      const state = v?.ok ? (() => { try { return JSON.parse(v.out).state; } catch { return null; } })() : null;
      if (state === "MERGED") merged = true;
      else if (state === "CLOSED") merged = false;
    }
    const into = r.into && !/^[0-9a-f]{7,40}$/i.test(r.into) ? r.into : "main";
    const exists = async (ref) => (await git(r.repo, ["rev-parse", "--verify", "--quiet", ref])).ok;
    if (merged == null && r.head && (await exists(into))) {
      if ((await git(r.repo, ["merge-base", "--is-ancestor", r.head, into])).ok) merged = true;
      else if (r.base) {
        const mine = await patchId(git, r.repo, ["diff", r.base, r.head]);
        if (mine) {
          const since = new Date(r.at - 86400000).toISOString();
          const commits = (await git(r.repo, ["log", into, `--since=${since}`, "--no-merges", "--format=%H", "-n", "100"])).out.split("\n").filter(Boolean);
          for (const c of commits) if ((await patchId(git, r.repo, ["show", "--format=", c])) === mine) { merged = true; break; }
        }
      }
    }
    if (merged == null && !(await exists(`refs/heads/${r.branch}`)) && !(r.pr && gh)) merged = false; // deleted without being merged
    if (merged == null && now - r.at > MERGE_WINDOW_MS) merged = false;
    if (merged != null) out.push({ id: r.id, merged, resolvedAt: now });
  }
  return out;
}

async function patchId(git, cwd, args) {
  const d = await git(cwd, args);
  if (!d.ok || !d.out.trim()) return null;
  const p = await git(cwd, ["patch-id", "--stable"], `${d.out}\n`);
  return p.ok ? p.out.split(/\s+/)[0] || null : null;
}

/** A small task, for exploring: a short goal, or one of the light kinds. */
export function isSmallTask(goal, kind) {
  const words = String(goal ?? "").trim().split(/\s+/).filter(Boolean).length;
  return (words > 0 && words <= 25) || /^(?:docs|test)\//.test(String(kind ?? ""));
}

/** git and gh runners for detectMerges, on this machine. */
export function mergeRunners(env = process.env, signal) {
  const run = (bin) => async (cwd, args, stdin = "") => {
    const r = await runProcess({ bin, args, cwd, stdin, env, signal, timeoutMs: 30000 }).catch(() => ({ code: 1, stdout: "" }));
    return { ok: r.code === 0, out: String(r.stdout ?? "") };
  };
  const ghBin = findExecutable("gh", env);
  return { git: run("git"), gh: ghBin ? (args) => run(ghBin)(process.cwd(), args) : null };
}

/**
 * Checks finished relays' branches for merges and records what it finds, at most once every
 * `everyMs` per process (the dashboard loads often). Never throws: a failure here only means
 * nothing new was learned. Returns how many records were decided.
 */
export async function checkMerges(gw, { repo = null, env = gw.env ?? process.env, signal, now = Date.now(), everyMs = 10 * 60000 } = {}) {
  try {
    const L = learnerFor(gw);
    if (!repo && gw._mergesCheckedAt && now - gw._mergesCheckedAt < everyMs) return 0;
    if (!repo) gw._mergesCheckedAt = now;
    const { git, gh } = mergeRunners(env, signal);
    // Asked again only for a branch that moved since it was last asked about (found measuring the open app: every
    // 10 minutes, git ran several times for each task still waiting to be merged, while nothing changed). A pull
    // request's state is on GitHub, and a record past its window is settled once: those are always asked.
    const stamps = (gw._mergeStamps ??= new Map());
    const intoOf = (r) => (r.into && !/^[0-9a-f]{7,40}$/i.test(r.into) ? r.into : "main");
    const stampOf = (r) => (r.repo && r.branch ? refsStamp(r.repo, [r.branch, intoOf(r)]) : null);
    const ask = L.outcomes().filter((r) => repo || r.pr || now - (r.at ?? 0) > MERGE_WINDOW_MS || !stampOf(r) || stamps.get(r.id) !== stampOf(r));
    const found = await detectMerges(ask, { git, gh, now, repo });
    for (const r of ask) { const st = stampOf(r); if (st) stamps.set(r.id, st); }
    L.resolve(found);
    return found.length;
  } catch { return 0; }
}
