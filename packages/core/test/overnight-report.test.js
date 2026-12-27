// `cli-baton report` (D-191): what happened while you were away, from the relays' state, the event
// log and git. Fixture relays and events in temp folders; no agent or model runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { overnightReport, renderOvernight, parseSince } from "../src/overnight.js";
import { appendEvent, makeEvent } from "../src/events.js";
import { writeRelay } from "../src/relay.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const NOW = Date.parse("2026-12-21T08:00:00Z");
const H = 3600000;

function fixture() {
  const proj = tmp("night-proj-"), shared = tmp("night-shared-");
  const view = { stateDir: join(proj, ".clibaton") };
  const relay = (id, extra) => writeRelay(view, { version: 1, id, worktree: join(proj, `wt-${id}`), repo: proj, goal: `Goal ${id}`, branch: `baton/relay-${id}`, into: "main", ...extra });
  const turn = (n, target, at, usage) => ({ n, target, at, usage });
  // Done, verified and merged; its PR is listed.
  relay("a", { status: "done", startedAt: NOW - 6 * H, endedAt: NOW - 5 * H, verification: { ok: true }, merge: { into: "main" }, pr: { url: "https://github.com/o/r/pull/3" },
    turns: [turn(1, "claude-sonnet", NOW - 5.5 * H, { input: 1000, output: 200, apiUsd: 0.5 }), turn(2, "codex", NOW - 5.2 * H, { input: 3000, output: 400, apiUsd: 0.25 })] });
  // Done, not verified, not merged: it needs you.
  relay("b", { status: "done", startedAt: NOW - 4 * H, endedAt: NOW - 3 * H, verification: { ok: false }, merge: { into: "main" }, turns: [turn(1, "codex", NOW - 3.5 * H, { input: 500, output: 50 })] });
  // Stuck.
  relay("c", { status: "stuck", startedAt: NOW - 2 * H, endedAt: NOW - 1 * H, turns: [turn(1, "claude-sonnet", NOW - 1.5 * H, { input: 100, output: 10, apiUsd: 0.1 })] });
  // Interrupted: "running" with a dead process.
  relay("d", { status: "running", pid: 999999, startedAt: NOW - 0.5 * H, turns: [] });
  // Two days old: outside a 12-hour window.
  relay("e", { status: "done", startedAt: NOW - 50 * H, endedAt: NOW - 49 * H, verification: { ok: true }, turns: [turn(1, "codex", NOW - 49.5 * H, { input: 9999, output: 9999, apiUsd: 9 })] });
  // Dismissed stuck relay: counted, but it doesn't need you.
  relay("f", { status: "stuck", startedAt: NOW - 3 * H, endedAt: NOW - 2.5 * H, dismissedAt: NOW - 2 * H, turns: [] });
  // A relay in a folder the report doesn't know: only in the event log.
  const ev = (type, data, at) => appendEvent(shared, makeEvent(type, { project: "elsewhere", relay: "z", ...data }, at));
  ev("relay-started", { goal: "Port the parser" }, NOW - 7 * H);
  ev("turn-finished", { turn: 1, agent: "claude-sonnet", tokens: { input: 2000, output: 300 }, apiUsd: 0.4 }, NOW - 6.5 * H);
  ev("needs-you", { reason: "limit", until: NOW + H }, NOW - 6 * H);
  appendEvent(shared, makeEvent("needs-you", { project: "old", relay: "y", reason: "stuck" }, NOW - 40 * H));
  return { proj, shared, name: basename(proj) };
}

test("--since reads lengths and dates", () => {
  assert.equal(parseSince("12h", NOW), NOW - 12 * H);
  assert.equal(parseSince("30m", NOW), NOW - 30 * 60000);
  assert.equal(parseSince("2d", NOW), NOW - 48 * H);
  assert.equal(parseSince("1w", NOW), NOW - 168 * H);
  assert.equal(parseSince("2026-12-20T20:00:00Z", NOW), Date.parse("2026-12-20T20:00:00Z"));
  assert.throws(() => parseSince("soon", NOW), /--since takes a length like 12h/);
});

test("the report counts relays, what needs you, tokens and API prices per agent, and PRs, within the window", async () => {
  const { proj, shared, name } = fixture();
  const merged = async (repo, branch) => branch === "baton/relay-a";
  const r = await overnightReport({ projects: [{ name, path: proj, stateDir: join(proj, ".clibaton") }], eventsDir: shared, since: NOW - 12 * H, now: NOW, merged, alive: () => false });
  assert.deepEqual(r.relays, { started: 6, done: 2, verified: 1, merged: 1, stuck: 2, needYou: 4 });
  assert.deepEqual(r.needing.map((w) => [w.project, w.id, w.why.replace(/:.*$|( until).*$/, "$1")]).sort(), [
    [name, "b", "done, not merged"], [name, "c", "stuck"], [name, "d", "interrupted"], ["elsewhere", "z", "waiting for a usage reset until"]
  ].sort());
  assert.deepEqual(r.agents["claude-sonnet"], { turns: 3, input: 3100, output: 510, apiUsd: 1.0, unpriced: 0 });
  assert.deepEqual(r.agents.codex, { turns: 2, input: 3500, output: 450, apiUsd: 0.25, unpriced: 1 });
  assert.deepEqual(r.prs, [{ project: name, id: "a", url: "https://github.com/o/r/pull/3" }]);
  const text = renderOvernight(r);
  assert.match(text, /6 relay\(s\) started, 2 done \(1 verified, 1 merged\), 2 stuck, 4 need you\./);
  assert.match(text, /claude-sonnet +3 turn\(s\) · +3,610 tokens · ≈\$1\.00/);
  assert.match(text, /codex +2 turn\(s\) · +3,950 tokens · ≈\$0\.25 \(1 turn\(s\) without an API price\)/);
  assert.match(text, /about \$1\.25 in all/);
  assert.match(text, /Pull requests opened:\n  - .* · relay a: https:\/\/github\.com\/o\/r\/pull\/3/);
  assert.doesNotMatch(text, /9,999|\$9/, "nothing from before the window");
  // A wider window takes the old relay in.
  const wide = await overnightReport({ projects: [{ name, path: proj }], eventsDir: shared, since: NOW - 72 * H, now: NOW, merged, alive: () => false });
  assert.equal(wide.relays.done, 3);
  assert.equal(wide.relays.stuck, 3);
});

test("an empty window says so", async () => {
  const r = await overnightReport({ projects: [], eventsDir: tmp("night-empty-"), since: NOW - H, now: NOW });
  assert.deepEqual(r.relays, { started: 0, done: 0, verified: 0, merged: 0, stuck: 0, needYou: 0 });
  assert.match(renderOvernight(r), /Nothing happened in that time\. `--since 2d` looks further back\./);
});

test("cli: report prints the summary, --json the data; report --save still makes the bug-report bundle", () => {
  const { proj } = fixture();
  const home = tmp("night-home-");
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "s"), LOCALAPPDATA: join(home, "l") };
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: proj, encoding: "utf8", env });
  // The fixture's times are fixed at 2026-12-21; a window back to before them covers them.
  const since = new Date(NOW - 12 * H).toISOString();
  const text = run("report", "--since", since);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /relay\(s\) started, 2 done \(1 verified, 0 merged\)/, "git can't find these fixture branches, so none counts as merged");
  const json = JSON.parse(run("report", "--since", since, "--json").stdout);
  assert.equal(json.relays.done, 2);
  assert.equal(run("report", "--since", "nope").status, 2);
  const bundle = run("bug-report");
  assert.equal(JSON.parse(bundle.stdout).kind, "cli-baton bug report");
  const out = join(home, "bundle.json");
  const saved = run("report", "--save", "--out", out);
  assert.equal(JSON.parse(saved.stdout).kind, "cli-baton bug report", "report --save is still the bundle");
  assert.equal(JSON.parse(readFileSync(out, "utf8")).kind, "cli-baton bug report");
  const help = run("help", "all");
  assert.match(help.stdout, /report \[--since 12h\] \[--json\]/);
  assert.match(help.stdout, /bug-report \[--session id\] \[--last-crash\] \[--save\]/);
});

test("a relay that stopped at its own turn, time or cost limit isn't \"waiting for a usage reset\": it carries on only when you say so (D-294)", async () => {
  const shared = mkdtempSync(join(tmpdir(), "overnight-own-limit-"));
  const ev = (relay, data, at) => appendEvent(shared, makeEvent("needs-you", { project: "p", relay, ...data }, at));
  ev("own", { reason: "limit" }, NOW - H);
  ev("usage", { reason: "limit", until: NOW + H }, NOW - H);
  // It waited for a reset, went on, and then ran out of turns: the last word counts.
  ev("both", { reason: "limit", until: NOW - 2 * H }, NOW - 3 * H);
  ev("both", { reason: "limit" }, NOW - H);
  const r = await overnightReport({ projects: [], eventsDir: shared, since: NOW - 12 * H, now: NOW });
  const why = Object.fromEntries(r.needing.map((w) => [w.id, w.why]));
  assert.match(why.usage, /^waiting for a usage reset until /);
  for (const id of ["own", "both"]) assert.equal(why[id], "stopped at its own limit (turns, hours or cost): `cli-baton relay --resume` carries on");
});
