// D-282: the dashboard says only what is so: a server that stopped, tests that never ran, why a task is stuck.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRelay } from "../src/relay.js";
import { dashboardReport, serveDashboard } from "../src/dashboard.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const fakeGw = () => ({ env: { HOME: tmp("honest-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } });
const report = (cwds) => dashboardReport(fakeGw(), { cwds, quota: false, sessions: false, learnMerges: false, events: false, alive: () => false });
const relay = (st) => { const p = tmp("honest-proj-"); writeRelay({ stateDir: join(p, ".clibaton") }, { version: 1, id: "r1", repo: p, worktree: join(p, "wt"), goal: "Fix the total", branch: "baton/relay-r1", into: "main", startedAt: Date.now() - 7200000, endedAt: Date.now() - 3600000, turns: [], ...st }); return p; };
const SET = { canChange: true, phone: [], settings: [{ name: "takeover", label: "Automatic takeover", help: "h", type: "bool", value: false, default: "off", from: "default" }, { name: "switch-at", label: "Switch at", help: "h", type: "text", value: 85, default: "85", from: "default" }] };

/** The page's own script with a stand-in document; `answer(path, options)` is the server. */
async function openPage(answer) {
  const s = await serveDashboard({ gateway: fakeGw(), token: "honest-token-0123456789abcd", port: 0, cwds: () => [] });
  let page;
  try { page = await (await fetch(s.url + "/")).text(); } finally { await s.close(); }
  const script = page.split("<script>")[1].split("</script>")[0], els = {}, ticks = [], on = {}, fields = {};
  const sandbox = {
    document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "", className: "", hidden: page.includes(`id="${id}" hidden`) }), querySelector: (q) => fields[q] ?? null, querySelectorAll: () => [], addEventListener: (k, f) => { (on[k] ??= []).push(f); } },
    location: { hash: "#token=x", pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
    setInterval: (f) => { ticks.push(f); return 0; }, setTimeout, fetch: async (p, o) => { const a = answer(p, o); if (a instanceof Error) throw a; return { ok: true, status: 200, json: async () => a }; }
  };
  new Function(...Object.keys(sandbox), script)(...Object.values(sandbox));
  const settle = () => new Promise((r) => setTimeout(r, 30));
  await settle();
  const click = async (cls, dataset) => { const b = { dataset, disabled: false }; for (const f of on.click) f({ target: { closest: (q) => (q === `button.${cls}` ? b : null) } }); await settle(); };
  return { els, page, fields, click, tick: async () => { for (const f of ticks) f(); await settle(); } };
}

test("the server stops: the page says so, with when its numbers are from, and takes it back when it answers again", async () => {
  const d = await report([relay({ status: "stuck", summary: "x" })]);
  let up = true;
  const p = await openPage((path) => (up ? (path === "/settings.json" ? SET : d) : new Error("Failed to fetch")));
  assert.match(p.els.sub.textContent, /^1 project · updated /);
  up = false; await p.tick();
  assert.match(p.els.sub.textContent, /^The dashboard has stopped\. What you see is from .+\. Start it again with: cli-baton dashboard$/);
  assert.equal(p.els.sub.className, "sub bad");
  p.fields['[data-set="switch-at"]'] = { value: "90" };
  await p.click("setsave", { name: "switch-at" });
  assert.match(p.els.settings.innerHTML, /Switch at[\s\S]*role="status"[^>]*>Not saved: the dashboard has stopped/);
  up = true; await p.tick();
  assert.match(p.els.sub.textContent, /^1 project · updated /);
  assert.equal(p.els.sub.className, "sub");
});

test("a setting's answer is next to its button, and every field has a name", async () => {
  const d = await report([relay({ status: "done" })]);
  const p = await openPage((path) => (path === "/settings.json" ? SET : path === "/settings" ? { ok: false, reason: "switch-at takes a whole percent from 1 to 100" } : d));
  p.fields['[data-set="switch-at"]'] = { value: "200" };
  await p.click("setsave", { name: "switch-at" });
  const row = p.els.settings.innerHTML.split("<tr>").find((r) => r.includes("Switch at"));
  assert.match(row, /role="status" class="muted bad">Not saved: switch-at takes a whole percent/);
  assert.match(row, /value="200"/, "what you typed is still there to correct");
  assert.match(p.els.settings.innerHTML, /<select data-set="takeover" aria-label="Automatic takeover"/);
});

test("a stuck task says why; one that couldn't run needs you too; tests that never ran aren't passed", async () => {
  const d = await report([relay({ status: "stuck", summary: "The same 2 tests kept failing: cart.test.js expects 12.50.\nmore" }), relay({ status: "unavailable", summary: "No agent can continue: none is signed in.", verify: 'node -e ""', verifyFrom: "none", baseline: { tests: { summary: "passed" } } })]);
  assert.deepEqual(d.finished.map((r) => r.tests), [null, null]);
  const p = await openPage((path) => (path === "/settings.json" ? SET : d)), needs = p.els.needs.innerHTML;
  assert.match(needs, /stuck<\/span>[\s\S]*The same 2 tests kept failing: cart\.test\.js expects 12\.50\./);
  assert.match(needs, /couldn(&#39;|')t run<\/span>[\s\S]*none is signed in[\s\S]*cli-baton doctor/);
});

test("no agent: the page says how to get one, without a button that needs Claude", async () => {
  const d = await report([relay({ status: "done" })]);
  const p = await openPage((path) => (path === "/settings.json" ? SET : d));
  assert.match(p.els.agents.innerHTML, /No coding agent found\. Install one \(Claude Code, Codex, Antigravity, Gemini CLI, OpenCode or Pi\)[\s\S]*cli-baton doctor/);
  assert.equal(p.els.rcwrap.hidden, true);
});

test("the message that the dashboard stopped stays in view when you have scrolled down (D-288)", async () => {
  const { readFileSync } = await import("node:fs");
  assert.match(readFileSync(new URL("../src/dashboard.js", import.meta.url), "utf8"), /p\.sub\.bad\{[^}]*position:sticky;top:0[^}]*background:var\(--bg\)/);
});
