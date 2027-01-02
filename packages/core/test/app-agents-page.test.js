// The app's Agents page (D-399): it shows and changes the order through the dashboard's own addresses (the logic
// is the engine's, app-agents.js), with a button for each move that says which agent it moves, and never calls an
// agent "Ready" that won't get work. The pictures in every state are taken by scripts/app-screens/shoot.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appView, localClock, orderRow } from "../src/app-view.js";

const page = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const body = page.slice(page.indexOf("function agentsPage() {"), page.indexOf("async function loadSettings() {"));

test("the Agents page reads and saves the order through the dashboard, sending back what it showed", () => {
  assert.match(page, /agentsCall\("\/agents-order\.json"\)/);
  assert.match(page, /agentsCall\("\/agents-order", \{ order, skip, stamp: agentsList\.stamp \}\)/, "a save says which list it changes, so one made meanwhile wins");
  assert.match(page, /agentsCall\(`\/agents-find\.json\?q=\$\{encodeURIComponent\(q\)\}`\)/);
  assert.doesNotMatch(page, /model-order\.json|keepAnswering|choices\(/, "no copy of the engine's logic in the page");
});

test("a row says what holds for that very model: the one at its limit is the one that says so", () => {
  const now = Date.parse("2027-01-02T12:00:00Z"), until = now + 91 * 60000, iso = (t) => new Date(t).toISOString().slice(11, 16), clock = { ...localClock, time: iso, when: iso };
  const report = { at: now, agents: [{ target: "groq", adapter: "opencode", state: "cooling", until }, { target: "v4", adapter: "opencode", state: "ready" }, { target: "codex", adapter: "codex", state: "ready", window: { name: "five_hour", usedPercent: 40 } }] };
  const agents = new Map(appView(report, { now, clock }).agents.map((a) => [a.adapter, a])), row = (r, o) => orderRow(r, agents.get(r.adapter), { now, clock, ...o });
  const groq = { adapter: "opencode", limit: { until } }, v4 = { adapter: "opencode", limit: null };
  assert.deepEqual(row(groq), { state: "limit", line: "At its limit until 13:31", left: null });
  assert.deepEqual(row(v4, { apart: true }), { state: "ready", line: "Ready. Usage left unknown", left: null });
  assert.match(row(v4).line, /^Ready\. Usage left unknown\. One model is at its limit until 13:31$/, "a limit newer than the list: which model it is isn't known yet");
  assert.equal(row({ adapter: "codex", limit: null }).left, 60);
  assert.equal(row({ adapter: "opencode", limit: { until: null } }).line, "At its limit; the reset time isn't known");
  assert.equal(row({ adapter: "opencode", limit: { until: now - 1000 } }).state, "ready", "the limit reset while the page was open");
  assert.equal(orderRow({ adapter: "acp", note: "not signed in", limit: null }, undefined).line, "Not signed in");
});

test("the page promises nothing by itself, and says what was searched, not what is typed now", () => {
  assert.doesNotMatch(body, /the next one carries on/, "finishing by itself is off until you turn it on");
  assert.match(body, /Nothing called “\$\{agentsFound\.q\}” in OpenCode/);
  assert.match(page, /if \(r\.error\) throw new Error\(r\.error\)/, "a search that failed isn't one that found nothing");
});

test("each move is a button that names the agent, in an ordered list; one is always kept", () => {
  assert.match(body, /el\("ol", \{ class: "order", "aria-label": "Who finishes your tasks, first to last" \}/);
  for (const what of ["Move \\$\\{r\\.name\\} up", "Move \\$\\{r\\.name\\} down", "Leave \\$\\{r\\.name\\} out", "Add \\$\\{r\\.name\\}"]) assert.match(body, new RegExp(`"aria-label": \`${what}\``), what);
  assert.match(body, /disabled: v\.order\.length === 1/, "the last one can't be left out");
  assert.doesNotMatch(body, /disabled: busy/, "a button that goes off while it saves would lose the keyboard's place");
  assert.match(body, /role: "status", text: agentsBusy/, "a screen reader hears that it is saving, and what came back");
});

test("what each agent does, its cost and the question a new model is asked are shown before it is added; never Ready", () => {
  for (const f of ["r.doesLine", "r.limitLine", "r.warning", "r.asks"]) assert.ok(body.includes(f), f);
  assert.doesNotMatch(body, /["']Ready["']|text: "ready"/);
  assert.match(body, /<label|el\("label", \{ for: "agents-q"/, "the field to find a model has its label");
});
