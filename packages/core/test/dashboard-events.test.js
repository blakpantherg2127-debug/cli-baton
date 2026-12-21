// Relay events on the dashboard (D-189): a "Recent" section with the last 20 events, newest first,
// and each running relay's last 3 under it. Events of dismissed relays are left out, and
// events.jsonl is read once per refresh. Uses a temp state folder; no agent runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { appendEvent, makeEvent, readEvents } from "../src/events.js";
import { dashboardReport, eventView, serveDashboard } from "../src/dashboard.js";
import { writeRelay } from "../src/relay.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const T0 = Date.now() - 3600000;

/** A state folder with 25 events: 10 for relay "run" (running), 10 for "old" (dismissed), 5 for "fin". */
function fixture() {
  const state = tmp("dev-state-"), project = tmp("dev-proj-");
  const name = basename(project);
  const ev = (i, relay, type, data = {}) => appendEvent(state, makeEvent(type, { relay, project: name, ...data }, T0 + i * 60000));
  let i = 0;
  for (let n = 1; n <= 10; n++) ev(i++, "old", "turn-finished", { turn: n, agent: "codex" });
  ev(i++, "run", "relay-started", { goal: "Add retries" });
  for (let n = 1; n <= 9; n++) ev(i++, "run", "turn-finished", { turn: n, agent: "claude", tests: `# pass ${n}` });
  for (let n = 1; n <= 4; n++) ev(i++, "fin", "turn-finished", { turn: n, agent: "claude" });
  ev(i++, "fin", "done", { verified: true, turns: 4 });
  const view = { stateDir: join(project, ".clibaton") };
  writeRelay(view, { version: 1, id: "run", worktree: join(project, "wt-run"), repo: project, goal: "Add retries", branch: "baton/relay-run", status: "running", pid: 424242, startedAt: T0, turns: [{ n: 1, target: "claude" }] });
  writeRelay(view, { version: 1, id: "old", worktree: join(project, "wt-old"), repo: project, goal: "Old one", branch: "baton/relay-old", status: "stuck", startedAt: T0, endedAt: T0 + 1, dismissedAt: T0 + 2, turns: [] });
  writeRelay(view, { version: 1, id: "fin", worktree: join(project, "wt-fin"), repo: project, goal: "Finished", branch: "baton/relay-fin", status: "done", startedAt: T0, endedAt: T0 + 3, turns: [{ n: 1, target: "claude" }] });
  return { state, project, name };
}
const fakeGw = (state) => ({ env: { HOME: tmp("dev-home-") }, stateDir: null, state: { dir: state }, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } });

test("eventView: the 20 newest, newest first, without dismissed relays; each running relay's last 3", () => {
  const { state, name } = fixture();
  const relays = [
    { project: name, id: "run", phase: "running", dismissed: false },
    { project: name, id: "old", phase: "finished", dismissed: true },
    { project: name, id: "fin", phase: "finished", dismissed: false }
  ];
  const v = eventView(state, relays);
  assert.equal(v.recent.length, 15, "25 events, 10 of them for a dismissed relay");
  assert.ok(v.recent.every((e) => e.relay !== "old"));
  assert.equal(v.recent[0].type, "done", "newest first");
  assert.ok(v.recent.every((e, i, a) => !i || a[i - 1].at >= e.at));
  assert.deepEqual(Object.keys(v.byRelay), [`${name}|run`], "only running relays");
  assert.deepEqual(v.byRelay[`${name}|run`].map((e) => e.turn), [9, 8, 7]);
  assert.deepEqual(eventView(null, relays), { recent: [], byRelay: {} });
  // Of 30 visible events, 20 are shown.
  for (let n = 0; n < 15; n++) appendEvent(state, makeEvent("needs-you", { relay: "fin", project: name, reason: "done-not-merged" }, T0 + 3600000 + n));
  assert.equal(eventView(state, relays).recent.length, 20);
});

test("dashboardReport reads events.jsonl once per refresh, and not at all for a button press", async () => {
  const { state, project } = fixture();
  let reads = 0;
  const counted = (d) => { reads++; return readEvents(d); };
  const d = await dashboardReport(fakeGw(state), { cwds: [project], quota: false, sessions: false, learnMerges: false, alive: (pid) => pid === 424242, readEvents: counted });
  assert.equal(reads, 1);
  assert.equal(d.relays.find((r) => r.id === "run").phase, "running");
  assert.equal(d.events.recent.length, 15);
  assert.equal(d.events.byRelay[`${basename(project)}|run`].length, 3);
  reads = 0;
  const quiet = await dashboardReport(fakeGw(state), { cwds: [project], quota: false, sessions: false, learnMerges: false, events: false, readEvents: counted });
  assert.equal(reads, 0);
  assert.deepEqual(quiet.events, { recent: [], byRelay: {} });
});

test("the page shows Recent with relative times, and the last 3 events under a running relay", async () => {
  const { state, project, name } = fixture();
  const gw = fakeGw(state);
  const token = "dev-token-0123456789abcdef";
  const d = await dashboardReport(gw, { cwds: [project], quota: false, sessions: false, learnMerges: false, alive: (pid) => pid === 424242 });
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [project] });
  try {
    const page = await (await fetch(s.url + "/")).text();
    const els = {};
    const sandbox = {
      document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }) },
      location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
      URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0, navigator: {},
      fetch: async () => ({ status: 200, json: async () => d })
    };
    const run = new Function(...Object.keys(sandbox), `return (async () => { ${page.split("<script>")[1].split("</script>")[0].replace("load().catch", "await load().catch")} })();`);
    await run(...Object.values(sandbox));
    const lines = els.recent.innerHTML.match(/<div class="ev">/g) ?? [];
    assert.equal(lines.length, 15);
    assert.match(els.recent.innerHTML, new RegExp(`m ago</span> ${name}: <span class="ok">done, verified</span> in 4 turn\\(s\\)`));
    assert.doesNotMatch(els.recent.innerHTML, /codex/, "the dismissed relay's events aren't shown");
    const card = els.relays.innerHTML;
    assert.equal((card.match(/<div class="ev">/g) ?? []).length, 3);
    assert.match(card, /turn 9 on claude · tests: # pass 9/);
    assert.doesNotMatch(card, /turn 6 on/);
    assert.ok(page.indexOf("<h2>Recent</h2>") > page.indexOf("<h2>Needs you</h2>"));
  } finally { await s.close(); }
});
