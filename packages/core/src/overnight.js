// `cli-baton report` (D-191): what happened while you were away, in one screen. Relays started,
// done, verified, merged, stuck and needing you; tokens and the cost at API prices per agent; and
// the pull requests opened. Read from the relays' own state in each project folder cli-baton knows,
// and from the relay event log (D-187) for relays whose folder isn't known. Reads only; no model calls.
import { many } from "./words.js";
import { basename, join } from "node:path";
import { listRelays } from "./relay.js";
import { readEvents } from "./events.js";
import { mergedInto, firstLine } from "./dashboard.js";
import { projectStateDir } from "./project-folder.js";

const ENDED_NOT_DONE = new Set(["stuck", "unverified", "needs-review", "changes-requested", "unavailable"]);
const UNITS = { m: 60000, h: 3600000, d: 86400000, w: 604800000 };

/** "12h", "30m", "2d", "1w" or a date ("2026-12-20", "2026-12-20T22:00") → a time in ms. */
export function parseSince(text, now = Date.now()) {
  const s = String(text ?? "12h").trim();
  const m = /^(\d+(?:\.\d+)?)\s*([mhdw])$/i.exec(s);
  if (m) return now - Number(m[1]) * UNITS[m[2].toLowerCase()];
  const t = Date.parse(s);
  if (Number.isFinite(t)) return t;
  throw new Error(`--since takes a length like 12h, 30m, 2d or 1w, or a date, not ${JSON.stringify(s)}`);
}

const keyOf = (project, relay) => `${project ?? ""}|${relay ?? ""}`;

/**
 * Builds the report. `projects` are { name, path, stateDir } (see projectFolders); `eventsDir` is
 * the shared state folder. `merged(repo, branch, into)` answers true, false or null (unknown).
 */
export async function overnightReport({ projects = [], eventsDir = null, since, now = Date.now(), alive = () => false, merged = mergedInto, readLog = readEvents } = {}) {
  const from = since ?? now - 12 * 3600000;
  const rows = new Map(); // key → what we know of one relay
  const byRepo = new Map(); // the same rows, by the name their events use
  const agents = {};
  const add = (target, u) => {
    const a = (agents[target] ??= { turns: 0, input: 0, output: 0, apiUsd: 0, unpriced: 0 });
    a.turns++;
    a.input += u?.input ?? 0;
    a.output += u?.output ?? 0;
    if (Number.isFinite(u?.apiUsd)) a.apiUsd += u.apiUsd; else a.unpriced++;
  };
  for (const p of projects) {
    let states = [];
    try { states = listRelays({ stateDir: p.stateDir ?? projectStateDir(p.path) }); } catch { states = []; }
    for (const st of states) {
      const turns = (st.turns ?? []).filter((t) => (t.at ?? 0) >= from);
      const touched = (st.startedAt ?? 0) >= from || (st.endedAt ?? 0) >= from || turns.length > 0;
      if (!touched) continue;
      for (const t of turns) add(t.target ?? "?", t.usage);
      const id = st.id ?? st.branch ?? null;
      const ended = (st.endedAt ?? 0) >= from;
      const row = {
        project: p.name ?? basename(p.path ?? ""), id, goal: st.goal ?? st.pickedUp?.task ?? null, branch: st.branch ?? null,
        started: (st.startedAt ?? 0) >= from, status: st.status ?? null,
        done: st.status === "done" && ended, verified: st.status === "done" && ended && Boolean(st.verification?.ok),
        stuck: ENDED_NOT_DONE.has(st.status) && ended,
        interrupted: st.status === "running" && !(st.pid && alive(st.pid, st.writtenAt)),
        pr: typeof st.pr?.url === "string" && /^https:\/\//.test(st.pr.url) ? st.pr.url : null,
        merged: null, dismissed: Boolean(st.dismissedAt), needs: null,
        alreadyFailing: st.status === "done" && Array.isArray(st.leftFailing) ? st.leftFailing.length : 0,
        // Why it couldn't run (D-198): the first line of its summary.
        cause: st.status === "unavailable" && st.summary ? firstLine(st.summary, 200) : null
      };
      if (row.done && st.branch && (st.merge?.into ?? st.into) && (st.repo ?? p.path)) row.merged = await merged(st.repo ?? p.path, st.branch, st.merge?.into ?? st.into);
      rows.set(keyOf(row.project, id), row);
      // Its events name the project by the relay's own repository (D-207), which differs from the
      // folder's name when that was reached by a link or an 8.3 short name (AREPOW~1).
      if (st.repo && basename(st.repo) !== row.project) byRepo.set(keyOf(basename(st.repo), id), row);
    }
  }
  // The event log: relays in folders cli-baton doesn't know, and why a relay needs you.
  let events = [];
  try { events = (readLog(eventsDir) ?? []).filter((e) => (e.at ?? 0) >= from); } catch { events = []; }
  for (const e of events) {
    const k = keyOf(e.project, e.relay);
    let row = rows.get(k) ?? byRepo.get(k);
    if (!row) {
      row = { project: e.project ?? "?", id: e.relay ?? null, goal: null, branch: e.branch ?? null, started: false, status: null, done: false, verified: false, stuck: false, interrupted: false, pr: null, merged: null, dismissed: false, needs: null, fromEvents: true };
      rows.set(k, row);
    }
    if (row.fromEvents) {
      if (e.type === "relay-started") { row.started = true; row.goal = e.goal ?? row.goal; }
      if (e.type === "turn-finished") add(e.agent ?? "?", { ...(e.tokens ?? {}), apiUsd: e.apiUsd });
      if (e.type === "done") { row.done = true; row.verified = Boolean(e.verified); row.status = "done"; }
      if (e.pr && /^https:\/\//.test(e.pr)) row.pr = e.pr;
    }
    // Only a wait has an end: without one, the relay stopped at a limit of its own and won't go on by itself (D-294).
    if (e.type === "needs-you" && e.reason === "limit" && !row.done) row.needs = e.until ? `waiting for a usage reset until ${new Date(e.until).toLocaleTimeString()}` : "stopped at its own limit (turns, hours or cost): `cli-baton relay --resume` carries on";
    if (e.type === "needs-you" && ENDED_NOT_DONE.has(e.reason) && row.fromEvents) { row.stuck = true; row.status = e.reason; }
  }
  const all = [...rows.values()];
  const needing = [];
  for (const r of all) {
    if (r.dismissed) continue;
    const why = r.interrupted ? "interrupted: `cli-baton relay --resume-all` carries on"
      : r.stuck && r.status === "unavailable" ? `couldn't run${r.cause ? `: ${r.cause}` : ""}`
      : r.stuck ? `${r.status}: say what you want with --correct`
      : r.done && r.merged === false ? `done, not merged${r.pr ? `: ${r.pr}` : ""}`
      : r.needs;
    if (why) needing.push({ project: r.project, id: r.id, goal: r.goal, why });
  }
  const count = (f) => all.filter(f).length;
  return {
    since: from, until: now,
    relays: { started: count((r) => r.started), done: count((r) => r.done), verified: count((r) => r.verified), merged: count((r) => r.merged === true), stuck: count((r) => r.stuck), needYou: needing.length },
    needing,
    agents,
    prs: all.filter((r) => r.pr && (r.done || r.started)).map((r) => ({ project: r.project, id: r.id, url: r.pr })),
    // Tests that failed before a relay started and that its goal didn't ask to fix (D-193): done didn't wait for them.
    alreadyFailing: all.filter((r) => r.alreadyFailing > 0 && r.done).map((r) => ({ project: r.project, id: r.id, tests: r.alreadyFailing })),
    events: events.length
  };
}

const n = (x) => Number(x || 0).toLocaleString("en-US");
const usd = (x) => `$${Number(x || 0).toFixed(2)}`;
const when = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The report as plain text for the terminal. */
export function renderOvernight(r) {
  const out = [];
  const x = r.relays;
  out.push(`Since ${when(r.since)}: ${many(x.started, "relay")} started, ${x.done} done (${x.verified} verified, ${x.merged} merged), ${x.stuck} stuck, ${x.needYou} ${x.needYou === 1 ? "needs" : "need"} you.`);
  for (const a of r.alreadyFailing ?? []) out.push(`  ${a.project}${a.id ? ` · relay ${a.id}` : ""}: ${a.tests} test${a.tests === 1 ? " was" : "s were"} already failing before the relay started (left out with --ignore-failing-before; worth a look).`);
  if (r.needing.length) {
    out.push("", "Needs you:");
    for (const w of r.needing) out.push(`  - ${w.project}${w.id ? ` · relay ${w.id}` : ""}${w.goal ? `: ${String(w.goal).slice(0, 80)}` : ""}`, `    ${w.why}`);
  }
  const names = Object.keys(r.agents).sort((a, b) => (r.agents[b].input + r.agents[b].output) - (r.agents[a].input + r.agents[a].output));
  if (names.length) {
    out.push("", "Per agent (turns · tokens · at API prices):");
    for (const k of names) {
      const a = r.agents[k];
      out.push(`  ${k.padEnd(16)} ${String(a.turns).padStart(3)} ${a.turns === 1 ? "turn " : "turns"} · ${n(a.input + a.output).padStart(10)} tokens · ${a.apiUsd ? `≈${usd(a.apiUsd)}` : "–"}${a.unpriced ? ` (${many(a.unpriced, "turn")} without an API price)` : ""}`);
    }
    const total = names.reduce((s, k) => s + r.agents[k].apiUsd, 0);
    if (total) out.push(`  At API prices, about ${usd(total)} in all. Subscriptions bill no price per call; this is what the same work would cost on the API.`);
  }
  if (r.prs.length) {
    out.push("", "Pull requests opened:");
    for (const p of r.prs) out.push(`  - ${p.project}${p.id ? ` · relay ${p.id}` : ""}: ${p.url}`);
  }
  if (!x.started && !x.done && !x.stuck && !names.length && !r.needing.length) out.push("", "Nothing happened in that time. `--since 2d` looks further back.");
  return out.join("\n");
}
