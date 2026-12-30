// Which agent finishes which kind of task: a small, local track record that routing learns from.
//
// Every relay turn is recorded per agent (adapter, not target id, so it survives config changes)
// and per kind of task: what the goal asks for (fix, feature, refactor, test, docs, perf) and the
// project's language. A turn either finished the task, made progress (fewer failing tests, or a
// failing suite now passing), or made none. Limits and errors are counted but never held against
// an agent: a usage limit says nothing about ability.
//
// Ranking is cautious. Each agent's rate for a kind is shrunk toward its overall rate, and the
// overall rate toward 50%, so one lucky turn can't reorder anything. An agent needs MIN_TURNS turns
// of a kind (or MIN_OVERALL overall) before its record counts, and agents without enough evidence
// keep their default places. No evidence means no reorder.
//
// The file lives in the machine's shared state folder (track-record.json) and holds counts only:
// no goals, paths or code.
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { statSync as statFile } from "node:fs";
/** A file's time, size and id, or null when it is missing. */
const fileStamp = (f) => { try { const s = statFile(f); return `${s.mtimeMs}|${s.size}|${s.ino}`; } catch { return null; } };

export const OUTCOMES = ["finish", "progress", "none", "limit", "error"];
const MIN_TURNS = 3;     // turns of this kind before an agent's record for it counts
const MIN_OVERALL = 5;   // turns of any kind before the overall record counts
const SHRINK = 2;        // pseudo-turns pulling a rate toward its prior
const MARGIN = 0.05;     // scores closer than this are a tie (the default order wins)

const KINDS = [
  ["fix", /\b(fix(es|ed|ing)?|bugs?|broken|crash(es|ing)?|regressions?|fail(s|ing|ure)?|incorrect|wrong|doesn'?t work|error)\b/i],
  ["perf", /\b(performance|faster|speed up|optimi[sz]e|slow(er)?|latency|memory usage)\b/i],
  ["refactor", /\b(refactor|rename|extract|clean ?up|restructure|reorgani[sz]e|simplify|split|move)\b/i],
  ["test", /\b((add|write|more|missing|increase)\s+(unit\s+|integration\s+)?tests?|test coverage|cover(age)? (for|of))\b/i],
  ["docs", /\b(document(ation)?|docs?|readme|changelog|docstrings?|comments?)\b/i],
  ["feature", /\b(add|implement|support|create|introduce|build|new|allow|enable|make)\b/i]
];
const LANGS = [
  ["ts", ["tsconfig.json"]], ["js", ["package.json"]], ["python", ["pyproject.toml", "setup.py", "requirements.txt", "setup.cfg"]],
  ["rust", ["Cargo.toml"]], ["go", ["go.mod"]], ["java", ["pom.xml", "build.gradle", "build.gradle.kts"]], ["ruby", ["Gemfile"]],
  ["php", ["composer.json"]], ["dotnet", ["global.json", "Directory.Build.props"]]
];

/** What a goal asks for, in one word. */
export function kindOfGoal(goal) {
  const g = String(goal ?? "");
  for (const [k, re] of KINDS) if (re.test(g)) return k;
  return "other";
}

/** The project's main language, judged from the files at its root. */
export function langOf(cwd) {
  if (!cwd) return "any";
  for (const [lang, files] of LANGS) if (files.some((f) => existsSync(join(cwd, f)))) return lang;
  return "any";
}

/** The key a task is recorded under: kind/language, e.g. "fix/js". */
export function taskKind(goal, cwd) { return `${kindOfGoal(goal)}/${langOf(cwd)}`; }

const blank = () => ({ turns: 0, finishes: 0, progress: 0, none: 0, limits: 0, errors: 0 });

export class TrackRecord {
  /** @param {{file?: string|null}} o  no file: kept in memory only */
  constructor({ file = null } = {}) {
    this.file = file;
    this.mem = { version: 1, kinds: {} };
  }

  read() {
    if (!this.file) return this.mem;
    // Read again only when the file changed: the open app asks at every refresh (found measuring it).
    const stamp = fileStamp(this.file);
    if (stamp && this.kept?.stamp === stamp) return structuredClone(this.kept.d);
    try { const d = JSON.parse(readFileSync(this.file, "utf8")); if (d?.version === 1 && d.kinds) { this.kept = { stamp, d }; return structuredClone(d); } } catch { /* missing or unreadable: start over */ }
    return { version: 1, kinds: {} };
  }

  write(d) {
    if (!this.file) { this.mem = d; return; }
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(d));
    try { renameSync(tmp, this.file); } catch { writeFileSync(this.file, JSON.stringify(d)); rmSync(tmp, { force: true }); }
  }

  /** Records one turn's outcome for an agent (adapter id) on a kind of task. */
  record(kind, agent, outcome) {
    if (!kind || !agent || !OUTCOMES.includes(outcome)) return;
    // Read, add, write: another relay on this machine may have recorded in between.
    const d = this.read();
    const s = ((d.kinds[kind] ??= {})[agent] ??= blank());
    if (outcome === "limit") s.limits++;
    else if (outcome === "error") s.errors++;
    else { s.turns++; if (outcome === "finish") s.finishes++; else if (outcome === "progress") s.progress++; else s.none++; }
    s.at = Date.now();
    this.write(d);
  }

  /** An agent's counts for one kind, and summed over all kinds. */
  stats(kind, agent) {
    const d = this.read();
    const k = d.kinds[kind]?.[agent] ?? blank();
    const all = blank();
    for (const per of Object.values(d.kinds)) { const s = per[agent]; if (s) for (const f of Object.keys(all)) all[f] += s[f] ?? 0; }
    return { kind: k, all };
  }

  /**
   * A score for how well an agent does this kind of task (0..1), or null without enough evidence.
   * A finishing turn counts 1, a turn with progress ½, a turn without progress 0.
   */
  score(kind, agent) {
    const { kind: k, all } = this.stats(kind, agent);
    const rate = (s, prior) => (s.finishes + 0.5 * s.progress + SHRINK * prior) / (s.turns + SHRINK);
    const overall = rate(all, 0.5);
    if (k.turns >= MIN_TURNS) return { score: rate(k, overall), turns: k.turns, finishes: k.finishes, basis: "kind" };
    if (all.turns >= MIN_OVERALL) return { score: overall, turns: all.turns, finishes: all.finishes, basis: "overall" };
    return null;
  }

  /**
   * Reorders candidates ({target, agent}) by their record for this kind. Candidates without enough
   * evidence keep their places; those with it are sorted among their own places. Returns
   * { order: target[], reason: string|null } (reason is set only when the order changed).
   */
  rank(kind, candidates) {
    const scored = candidates.map((c, i) => ({ ...c, i, s: this.score(kind, c.agent) }));
    const slots = scored.filter((c) => c.s).map((c) => c.i);
    if (slots.length < 2) return { order: candidates.map((c) => c.target), reason: null };
    const ranked = scored.filter((c) => c.s).sort((a, b) => (Math.abs(b.s.score - a.s.score) < MARGIN ? a.i - b.i : b.s.score - a.s.score));
    const out = scored.map((c) => c.target);
    slots.forEach((slot, j) => { out[slot] = ranked[j].target; });
    const changed = out.some((t, i) => t !== candidates[i].target);
    const describe = (c) => `${c.agent} ${Math.round(c.s.score * 100)}% over ${c.s.turns} ${c.s.basis === "kind" ? `${kind} ` : "earlier "}${c.s.turns === 1 ? "turn" : "turns"}`;
    return { order: out, reason: changed ? `track record: ${[...new Set(ranked.map(describe))].join(", ")}` : null };
  }

  /** Every kind and agent, for `cli-baton track-record`. */
  table() {
    const d = this.read();
    const rows = [];
    for (const [kind, per] of Object.entries(d.kinds).sort()) for (const [agent, s] of Object.entries(per).sort()) rows.push({ kind, agent, ...s, score: this.score(kind, agent)?.score ?? null });
    return rows;
  }

  reset() { this.write({ version: 1, kinds: {} }); }
}

/** The gateway's track record: in the shared state folder, or in memory when there is none. */
export function trackRecordFor(gw) {
  if (!gw._trackRecord) gw._trackRecord = new TrackRecord({ file: gw.state?.dir ? join(gw.state.dir, "track-record.json") : null });
  return gw._trackRecord;
}
