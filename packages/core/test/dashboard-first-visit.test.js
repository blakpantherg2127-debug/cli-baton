// D-206: the dashboard's first visit, before anything has run, shows three steps to start (each with
// its command and a copy button, and a link to the quickstart) instead of empty sections. As soon as a
// relay exists, the normal page. Fixture state folders; the page's own script runs in Node with a
// stand-in document, as the other dashboard tests do. No agent or model runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRelay } from "../src/relay.js";
import { dashboardReport, serveDashboard } from "../src/dashboard.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const fakeGw = () => ({ env: { HOME: tmp("first-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } });
const report = (proj) => dashboardReport(fakeGw(), { cwds: [proj], quota: false, sessions: false, learnMerges: false, events: false, alive: () => false });
function withRelay() {
  const proj = tmp("first-proj-");
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, id: "r1", repo: proj, goal: "Add retries", branch: "baton/relay-r1", into: "main", status: "done", startedAt: Date.now() - 7200000, endedAt: Date.now() - 3600000, turns: [] });
  return proj;
}

/** The page's own script, run against `d` with a stand-in document; returns the elements it wrote. */
async function runPage(d) {
  const token = "first-visit-token-0123456789ab";
  const s = await serveDashboard({ gateway: fakeGw(), token, port: 0, cwds: () => [] });
  let page;
  try { page = await (await fetch(s.url + "/")).text(); } finally { await s.close(); }
  const script = page.split("<script>")[1].split("</script>")[0];
  const els = {};
  const sandbox = {
    document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "", hidden: page.includes(`id="${id}" hidden`) }) },
    location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
    URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0,
    fetch: async () => ({ status: 200, json: async () => d })
  };
  const run = new Function(...Object.keys(sandbox), `return (async () => { ${script.replace("load().catch", "await load().catch")} })();`);
  await run(...Object.values(sandbox));
  return { els, page };
}

test("the data says it's a first visit only when nothing exists yet", async () => {
  assert.equal((await report(tmp("first-empty-"))).firstVisit, true, "an empty state folder");
  assert.equal((await report(withRelay())).firstVisit, false, "one relay");
});

test("a first visit shows the three steps, escaped, and hides the empty sections", async () => {
  const d = await report(tmp("first-empty-"));
  const { els, page } = await runPage(d);
  assert.equal(els.start.hidden, false);
  for (const id of ["act1", "act2", "stats"]) assert.equal(els[id].hidden, true, `${id} is hidden`);
  const html = els.start.innerHTML;
  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.match(html, /<code>npx cli-baton doctor<\/code><\/pre><button type="button" class="copy" data-copy="npx cli-baton doctor">copy<\/button>/);
  assert.match(html, /<code>npx cli-baton continue<\/code>/);
  assert.match(html, /<code>npx cli-baton relay &quot;Add a --json flag to the report command&quot; --verify &quot;npm test&quot;<\/code>/, "quotes escaped in the text");
  assert.match(html, /data-copy="npx cli-baton relay &quot;Add a --json flag to the report command&quot; --verify &quot;npm test&quot;"/, "and in the copy button's attribute");
  assert.ok(!/"Add a/.test(html), "no raw quote anywhere");
  assert.match(html, /<a href="https:\/\/github\.com\/blakpantherg2127-debug\/cli-baton\/blob\/main\/docs\/QUICKSTART\.md" target="_blank" rel="noopener">the quickstart<\/a>/);
  // Phone layout: the steps keep a full-width copy button where other copy buttons are hidden.
  assert.match(page, /button\.copy\{display:none\}\.start button\.copy\{display:block;width:100%;min-height:44px/);
});

test("once a relay exists, the normal page", async () => {
  const d = await report(withRelay());
  const { els } = await runPage(d);
  assert.equal(els.start.hidden, true);
  assert.equal(els.start.innerHTML, "");
  for (const id of ["act1", "act2", "stats"]) assert.equal(els[id].hidden, false, `${id} shows`);
  assert.match(els.finished.innerHTML, /Add retries/);
});

test("a relay at work in your own folder isn't said to conflict: nobody has looked yet (D-307)", async () => {
  const proj = tmp("first-inplace-");
  writeRelay({ stateDir: join(proj, ".clibaton") }, { version: 1, id: null, repo: proj, goal: "Add retries", branch: "baton/relay-r2", startBranch: "main", status: "running", pid: process.pid, startedAt: Date.now() - 60000, turns: [] });
  const d = await dashboardReport(fakeGw(), { cwds: [proj], quota: false, sessions: false, learnMerges: false, events: false, alive: () => true });
  const { els } = await runPage(d), html = Object.values(els).map((e) => e.innerHTML).join("\n");
  assert.match(html, /Add retries/); assert.doesNotMatch(html, /conflicts with/);
});
