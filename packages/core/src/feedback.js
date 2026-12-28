// `cli-baton feedback` (D-211): a tester's report in one command. A ready-to-paste issue body with their
// words, versions, the agents found and the mode each runs in, the last relay in this folder (no code
// or diffs) and the last unexpected crash (D-210), all redacted the way bug-report redacts. It is only
// printed (or saved with --save); nothing is sent anywhere.
import { many } from "./words.js";
import { platform, release, arch } from "node:os";
import { listRelays } from "./relay.js";
import { lastCrash, crashScrubber } from "./crash.js";
import { projectStateDir } from "./project-folder.js";

const failNames = (t) => (t?.failedNames ?? (t?.failures ?? []).map((f) => (typeof f === "string" ? f : f?.name))).filter(Boolean);
const firstLine = (s) => String(s ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";

/** The newest relay recorded in this folder (in place or in a worktree), or null. */
export function lastRelayIn(cwd) {
  const all = listRelays({ stateDir: projectStateDir(cwd) });
  return all.sort((a, b) => (a.endedAt ?? a.startedAt ?? 0) - (b.endedAt ?? b.startedAt ?? 0)).at(-1) ?? null;
}

/** What an issue needs about one relay: status, turns, agents, its done or stop line, failing test names. */
export function relayFacts(st) {
  if (!st) return null;
  const turns = st.turns ?? [];
  const last = turns.at(-1)?.tests ?? null;
  return {
    id: st.id ?? null,
    status: st.status ?? null,
    turns: turns.length,
    agents: [...new Set(turns.map((t) => t.target).filter(Boolean))],
    line: firstLine(st.summary),
    tests: last ? { passed: last.passed ?? null, failed: last.failed ?? null, failing: failNames(last).slice(0, 20) } : null,
    startedAt: st.startedAt ? new Date(st.startedAt).toISOString() : null,
    endedAt: st.endedAt ? new Date(st.endedAt).toISOString() : null
  };
}

/** Builds the issue body (Markdown). `agents` are { target, state, mode }. */
export function feedbackBody({ words = "", version = null, agents = [], relay = null, crash = null, env = process.env, home, now = Date.now() } = {}) {
  const scrub = crashScrubber(env, home);
  const out = [];
  out.push("## What happened", "", words.trim() ? words.trim() : "_(say what happened, what you expected, and what you ran)_", "");
  out.push("## Versions", "", `- cli-baton ${version ?? "?"}`, `- Node ${process.versions.node}`, `- ${platform()} ${release()} (${arch()})`, "");
  out.push("## Agents found", "");
  if (agents.length) for (const a of agents) out.push(`- ${a.target}: ${a.state}${a.mode ? ` · ${a.mode}` : ""}`);
  else out.push("- none: `cli-baton doctor` says why");
  out.push("");
  out.push("## The last relay in this folder", "");
  const r = relayFacts(relay);
  if (!r) out.push("No relay has run in this folder.");
  else {
    out.push(`- ${r.id ? `relay ${r.id}: ` : ""}${r.status ?? "unknown"} after ${many(r.turns, "turn")}${r.agents.length ? ` on ${r.agents.join(", ")}` : ""}`);
    if (r.startedAt) out.push(`- started ${r.startedAt}${r.endedAt ? `, ended ${r.endedAt}` : ""}`);
    if (r.line) out.push(`- ${r.line}`);
    if (r.tests) out.push(`- last test run: ${r.tests.passed ?? "?"} passed, ${r.tests.failed ?? "?"} failed${r.tests.failing.length ? `: ${r.tests.failing.join(", ")}` : ""}`);
  }
  out.push("");
  out.push("## The last unexpected crash", "");
  if (!crash) out.push("None saved on this machine.");
  else out.push(`- ${crash.at}: ${crash.error}`, `- command: \`${(crash.command ?? []).join(" ")}\``, "", "```", crash.stack ?? "", "```");
  out.push("", `_Made by \`cli-baton feedback\` on ${new Date(now).toISOString()}. Redacted; nothing was sent anywhere._`);
  return out.map(scrub).join("\n") + "\n";
}

/** Everything `cli-baton feedback` gathers, from a gateway. */
export async function gatherFeedback(gw, { words, cwd = process.cwd(), sharedDir, version, env = process.env, home } = {}) {
  let modes = [];
  try { modes = (await gw.permissionModes?.()) ?? []; } catch { modes = []; }
  const modeOf = new Map(modes.flatMap((m) => (m.targets ?? []).map((t) => [t, m.label])));
  const agents = gw.status().targets.map((t) => ({ target: t.target, state: t.state, mode: modeOf.get(t.target) ?? null }));
  let relay = null;
  try { relay = lastRelayIn(cwd); } catch { relay = null; }
  return feedbackBody({ words, version, agents, relay, crash: sharedDir ? lastCrash(sharedDir) : null, env, home });
}
