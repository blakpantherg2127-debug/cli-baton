// D-198: the dashboard and `cli-baton report` say why a relay couldn't run (the first line of its
// summary, as D-194 writes it for broken links) and how many tests had failed before a relay started
// (D-193), or were left out with --ignore-failing-before. Fixture relays in a temp state folder; the
// page's own why() and esc() run in Node; no agent or model runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { writeRelay } from "../src/relay.js";
import { dashboardReport, serveDashboard, firstLine } from "../src/dashboard.js";
import { overnightReport, renderOvernight } from "../src/overnight.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const NOW = Date.now();
const H = 3600000;
const BROKEN = "Setup left 2 broken links in node_modules: node_modules/@acme/core points to <missing> ../packages/core.\nThis happens when a Store app redirects the folder. Nothing ran.";

function fixture() {
  const proj = tmp("why-proj-");
  const view = { stateDir: join(proj, ".clibaton") };
  const relay = (id, extra) => writeRelay(view, { version: 1, id, worktree: join(proj, `wt-${id}`), repo: proj, goal: `Goal ${id}`, branch: `baton/relay-${id}`, into: "main", startedAt: NOW - 2 * H, turns: [], ...extra });
  relay("u", { status: "unavailable", endedAt: NOW - H, summary: BROKEN });
  relay("d", { status: "done", endedAt: NOW - H, failingBefore: ["the tool is installed", "parses dates"], ignoreFailingBefore: true, leftFailing: ["the tool is installed"], turns: [{ n: 1, target: "aa", at: NOW - 1.5 * H }] });
  relay("r", { status: "running", pid: 424242, failingBefore: ["the tool is installed"], turns: [{ n: 1, target: "aa", at: NOW - 1.5 * H }] });
  relay("s", { status: "stuck", endedAt: NOW - H, summary: "Stuck after 3 turns." });
  return { proj, name: basename(proj) };
}
const fakeGw = () => ({ env: { HOME: tmp("why-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } });

test("firstLine: the first line with text, cut to a length", () => {
  assert.equal(firstLine("\n\n  first one  \nsecond"), "first one");
  assert.equal(firstLine("x".repeat(400), 300).length, 300);
  assert.equal(firstLine(null), "");
});

test("the dashboard's data: why a relay couldn't run, and the tests that failed before", async () => {
  const { proj } = fixture();
  const d = await dashboardReport(fakeGw(), { cwds: [proj], quota: false, sessions: false, learnMerges: false, events: false, alive: (pid) => pid === 424242 });
  const all = [...d.relays, ...d.finished];
  const by = (id) => all.find((r) => r.id === id);
  assert.equal(by("u").unavailable, BROKEN.split("\n")[0], "the first line only");
  assert.equal(by("u").failingBefore, 0);
  assert.equal(by("d").failingBefore, 2);
  assert.equal(by("d").leftOut, true);
  assert.equal(by("d").unavailable, null);
  assert.equal(by("r").failingBefore, 1);
  assert.equal(by("r").leftOut, false);
  assert.equal(by("s").unavailable, null, "only a relay that couldn't run");
});

test("the page shows them on the relay's card, escaped", async () => {
  const gw = fakeGw();
  const s = await serveDashboard({ gateway: gw, token: "why-token-0123456789abcdef01", port: 0, cwds: () => [] });
  let html;
  try { html = await (await fetch(s.url + "/")).text(); } finally { await s.close(); }
  const pick = (start) => { const i = html.indexOf(start); assert.ok(i >= 0, start); return html.slice(i, html.indexOf("\n", i)); };
  const why = new Function(`${pick("const esc=")}; ${pick("function why(")}; return why;`)();
  const out = why({ unavailable: BROKEN.split("\n")[0], failingBefore: 0 });
  assert.match(out, /points to &lt;missing&gt; \.\.\/packages\/core\./);
  assert.doesNotMatch(out, /<missing>/);
  assert.equal(why({ failingBefore: 1 }), '<div class="muted">1 test failed before it started</div>');
  assert.equal(why({ failingBefore: 2, leftOut: true }), '<div class="muted">2 tests left out (failed before it started)</div>');
  assert.equal(why({ failingBefore: 0 }), "");
  assert.match(html, /\+'<\/div>'\+why\(r\)\+/, "every relay card calls it");
});

test("report lists a relay that couldn't run under Needs you, with the first line of why", async () => {
  const { proj, name } = fixture();
  const r = await overnightReport({ projects: [{ name, path: proj, stateDir: join(proj, ".clibaton") }], eventsDir: tmp("why-events-"), since: NOW - 12 * H, now: NOW, merged: async () => false, alive: (pid) => pid === 424242 });
  const u = r.needing.find((w) => w.id === "u");
  assert.equal(u.why, `couldn't run: ${BROKEN.split("\n")[0]}`);
  assert.equal(r.needing.find((w) => w.id === "s").why, "stuck: say what you want with --correct", "other stuck relays are as before");
  const text = renderOvernight(r);
  assert.match(text, /Needs you:[\s\S]*relay u: Goal u\n {4}couldn't run: Setup left 2 broken links in node_modules/);
  assert.doesNotMatch(text, /Nothing ran\./, "only the first line");
});
