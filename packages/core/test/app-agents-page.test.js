// The app's Agents page (D-399): it shows and changes the order through the dashboard's own addresses (the logic
// is the engine's, app-agents.js), with a button for each move that says which agent it moves, and never calls an
// agent "Ready" that won't get work. The pictures in every state are taken by scripts/app-screens/shoot.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const body = page.slice(page.indexOf("function agentsPage() {"), page.indexOf("async function loadSettings() {"));

test("the Agents page reads and saves the order through the dashboard, sending back what it showed", () => {
  assert.match(page, /agentsCall\("\/agents-order\.json"\)/);
  assert.match(page, /agentsCall\("\/agents-order", \{ order, skip, stamp: agentsList\.stamp \}\)/, "a save says which list it changes, so one made meanwhile wins");
  assert.match(page, /agentsCall\(`\/agents-find\.json\?q=\$\{encodeURIComponent\(q\)\}`\)/);
  assert.doesNotMatch(page, /model-order\.json|keepAnswering|choices\(/, "no copy of the engine's logic in the page");
});

test("each move is a button that names the agent, in an ordered list; one is always kept", () => {
  assert.match(body, /el\("ol", \{ class: "order", "aria-label": "Who finishes your tasks, first to last" \}/);
  for (const what of ["Move \\$\\{r\\.name\\} up", "Move \\$\\{r\\.name\\} down", "Leave \\$\\{r\\.name\\} out", "Add \\$\\{r\\.name\\}"]) assert.match(body, new RegExp(`"aria-label": \`${what}\``), what);
  assert.match(body, /disabled: busy \|\| v\.order\.length === 1/, "the last one can't be left out");
  assert.match(body, /role: "status", text: agentsBusy/, "a screen reader hears that it is saving, and what came back");
});

test("what each agent does, its cost and the question a new model is asked are shown before it is added; never Ready", () => {
  for (const f of ["r.doesLine", "r.limitLine", "r.warning", "r.asks"]) assert.ok(body.includes(f), f);
  assert.doesNotMatch(body, /["']Ready["']|text: "ready"/);
  assert.match(body, /<label|el\("label", \{ for: "agents-q"/, "the field to find a model has its label");
});
