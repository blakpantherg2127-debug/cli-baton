// What a person ran into using cli-baton for an evening (D-298, D-299): the page, the phone, the words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { serveDashboard } from "../src/dashboard.js";
import { privateAddresses } from "../src/remote-access.js";
import { TrackRecord } from "../src/track-record.js";
import { listText } from "../src/pick-models.js";
import { renderEvent } from "../src/events.js";
import { many, limitName } from "../src/words.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const H = 3600000, MIN = 60000;
const row = (x) => ({ project: "shop", path: "/p/shop", repo: "/p/shop", id: null, agents: [], turns: 1, switches: 0, status: "done", phase: "finished", verification: null, summary: null, outsideCode: [], endedAt: Date.now(), ...x, ref: x.ref ?? x.branch });
const base = (x = {}) => ({ at: Date.now(), firstVisit: false, counts: { running: 0, waiting: 0, interrupted: 0, queued: 0, finished: 0, verified: 0 }, relays: [], queued: [], finished: [], agents: [], stopped: [], projects: [], order: null, learned: null, spending: { total: { input: 0, output: 0, usd: 0 }, byAgent: {} }, events: { recent: [], byRelay: {} }, ...x });
const ready = (branch, x = {}) => row({ branch, goal: `Goal ${branch}`, merged: false, merge: { into: "main", clean: true, conflicts: [] }, prAt: null, pr: null, prProblem: null, ...x });

/** The page with a small browser around it: what it shows, its clock, its clicks and its mouse. */
async function page(first) {
  const gw = { env: { HOME: tmp("finds-home-") }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const s = await serveDashboard({ gateway: gw, token: "finds-token-0123456789abcdef", port: 0, cwds: () => [] });
  let html; try { html = await (await fetch(`${s.url}/`)).text(); } finally { await s.close(); }
  const els = {}, on = {}, posts = [], p = { data: first, els, posts, now: Date.now(), answer: { ok: true, pid: 1 } };
  class FakeDate extends Date { constructor(...a) { a.length ? super(...a) : super(p.now); } static now() { return p.now; } }
  let tick;
  const el = (id) => (els[id] ??= { html: "", draws: 0, get innerHTML() { return this.html; }, set innerHTML(h) { this.html = h; this.draws++; }, textContent: "", on: {}, get children() { return this.innerHTML.split('<div class="card').slice(1).map(() => ({ offsetHeight: 90 })); }, addEventListener(t, f) { this.on[t] = f; } });
  const sandbox = {
    document: { getElementById: el, addEventListener: (t, f) => { on[t] = f; }, querySelector: () => null, querySelectorAll: () => [] },
    location: { hash: "#token=x", pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
    Date: FakeDate, setInterval: (f) => { tick = f; return 0; }, navigator: {},
    fetch: async (u, o) => { if (o?.method === "POST") { posts.push([u, JSON.parse(o.body ?? "{}")]); return { status: 200, ok: true, json: async () => p.answer }; } return u === "/dashboard.json" ? { status: 200, ok: true, json: async () => p.data } : { status: 404, ok: false, json: async () => ({}) }; }
  };
  await new Function(...Object.keys(sandbox), `return (async () => { ${html.split("<script>")[1].split("</script>")[0].replace("load().catch", "await load().catch")} })();`)(...Object.values(sandbox));
  p.tick = async (ms = 10000) => { p.now += ms; await tick(); };
  p.click = async (cls, dataset) => { on.click({ target: { closest: (q) => (q === `button.${cls}` ? { dataset, disabled: false, parentNode: { querySelector: () => null } } : null) } }); await new Promise((r) => setTimeout(r, 20)); };
  p.mouse = (over, how = "pointermove") => els.needs.on[over ? how : "pointerleave"]({ pointerType: "mouse" });
  return p;
}

test("Create PR says what it does and asks before it pushes; its message goes when the answer is in", async () => {
  const p = await page(base({ finished: [ready("baton/a")] }));
  const at = { path: "/p/shop", id: "baton/a" };
  await p.click("askpr", at);
  assert.deepEqual(p.posts, [], "one click pushes nothing");
  assert.match(p.els.needs.innerHTML, /pushes the branch to GitHub and opens a draft pull request there\..*Yes, open it.*Cancel/);
  await p.click("nopr", at);
  assert.match(p.els.needs.innerHTML, /class="askpr"/); assert.doesNotMatch(p.els.needs.innerHTML, /Yes, open it/);
  await p.click("askpr", at); await p.click("openpr", { ...at, at: "" });
  assert.deepEqual(p.posts, [["/pr", { project: "/p/shop", id: "baton/a" }]]);
  assert.match(p.els.needs.innerHTML, /opening the pull request…/);
  p.data = base({ finished: [ready("baton/a", { prAt: p.now, prProblem: "this project has no GitHub remote" })] });
  await p.tick();
  assert.match(p.els.needs.innerHTML, /No pull request yet: this project has no GitHub remote/);
  assert.doesNotMatch(p.els.needs.innerHTML, /opening the pull request/);
});

test("a card that goes away leaves its room while the mouse is on the list, so no button slides under a click", async () => {
  const p = await page(base({ finished: ["a", "b", "c"].map((x) => ready(`baton/${x}`)) }));
  p.mouse(true);
  p.data = base({ finished: ["a", "c", "new"].map((x) => ready(`baton/${x}`)) });
  await p.tick(5000);
  const order = () => [...p.els.needs.innerHTML.matchAll(/class="goal">Goal baton\/(\w+)|class="card gone" style="height:(\d+)px"/g)].map((m) => m[1] ?? `gap ${m[2]}`);
  assert.deepEqual(order(), ["a", "gap 90", "c", "new"]);
  p.mouse(false);
  assert.deepEqual(order(), ["a", "c", "new"]);
  // A press counts too: the mouse may have been still for a while before it.
  await p.tick(20000);
  p.mouse(true, "pointerdown"); p.data = base({ finished: ["c", "new"].map((x) => ready(`baton/${x}`)) });
  await p.tick(1000);
  assert.deepEqual(order(), ["gap 90", "c", "new"]);
  // A mouse left lying on the page doesn't hold it for ever.
  p.mouse(true); p.data = base({ finished: [ready("baton/c")] });
  await p.tick(20000);
  assert.deepEqual(order(), ["c"]);
});

test("a refresh that changes nothing leaves the buttons alone, so none is swapped between press and release", async () => {
  const p = await page(base({ finished: [ready("baton/a", { endedAt: 1 })] })), n = p.els.needs.draws;
  await p.tick(); await p.tick();
  assert.equal(p.els.needs.draws, n);
  assert.match(p.els.needs.innerHTML, /Goal baton\/a/);
});

test("running work is shown above the cards that wait, only while something runs", async () => {
  const p = await page(base({ relays: [row({ branch: "baton/r", goal: "Now", status: "running", phase: "running" })], finished: [ready("baton/a")] }));
  assert.equal(p.els.act1.className, "busy");
  assert.match(p.els.relays.innerHTML, /Now/);
  p.data = base({ finished: [ready("baton/a")] });
  await p.tick();
  assert.equal(p.els.act1.className, "");
});

test("the page's words: days, plain reasons, one name for finished work, nothing about tests where there are none", async () => {
  const now = Date.now(), v = { ok: true, full: true, checks: [], problems: [], clean: null, sha: null, note: null };
  const ev = (type, ago, x) => ({ type, at: now - ago, project: "shop", relay: "1", ...x });
  const p = await page(base({
    finished: [row({ branch: "baton/a", goal: "A", verification: v }), row({ branch: "baton/b", goal: "B", verification: { ...v, full: false, noTests: true } })],
    events: { byRelay: {}, recent: [ev("needs-you", 166 * H + 22 * MIN, { reason: "done-not-merged" }), ev("done", 5000, { turns: 1, verified: true }), ev("done", 3 * H, { turns: 2, verified: true })] }
  }));
  assert.match(p.els.recent.innerHTML, /7 days ago<\/span>.*finished, not merged yet/);
  assert.match(p.els.recent.innerHTML, /just now<\/span>.* in 1 turn</); assert.match(p.els.recent.innerHTML, /3h 0m ago<\/span>.* in 2 turns</);
  assert.match(p.els.finished.innerHTML, /class="st ok">done and verified</);
  assert.match(p.els.finished.innerHTML, /there are no tests, and nothing else was checked/);
  assert.doesNotMatch(p.els.finished.innerHTML, /its tests pass/);
  assert.match(p.els.devices.innerHTML, /on your phone.*cli-baton dashboard --lan/);
});

test("--lan offers the address a phone can reach, not the networks inside this computer", () => {
  const a = (address, mac = "a4:bb:6d:00:00:01") => ({ address, mac, internal: false });
  const real = { "Wi-Fi": [a("fd12:3456::9"), a("192.168.1.20")] };
  assert.deepEqual(privateAddresses({ ...real, "Ethernet 3": [a("192.168.56.1", "0a:00:27:00:00:0c")], "vEthernet (WSL (Hyper-V firewall))": [a("172.28.0.1", "00:15:5d:01:02:03")], docker0: [a("172.17.0.1")], Tailscale: [a("fd7a:115c:a1e0::1")] }), ["192.168.1.20"]);
  assert.deepEqual(privateAddresses({ "Wi-Fi": [a("fd12:3456::9")] }), ["fd12:3456::9"], "an IPv6-only network still works");
  assert.deepEqual(privateAddresses({ eth0: [a("10.0.2.15", "08:00:27:00:00:01")] }), ["10.0.2.15"], "inside a virtual machine its only network counts");
  assert.deepEqual(privateAddresses({ lo: [{ address: "127.0.0.1", internal: true }], eth0: [a("8.8.8.8")] }), []);
});

test("the words in the terminal", () => {
  assert.equal(many(1, "turn"), "1 turn"); assert.equal(many(0, "turn"), "0 turns");
  assert.deepEqual(["five_hour", "seven_day", "seven_day_opus", "5h", "weekly", null].map(limitName), ["5-hour", "7-day", "7-day (opus)", "5-hour", "weekly", "usage"]);
  assert.match(renderEvent({ type: "needs-you", at: 0, project: "shop", reason: "done-not-merged" }), /shop: finished, not merged yet/);
  const t = new TrackRecord({ file: join(tmp("finds-track-"), "t.json") });
  for (let i = 0; i < 12; i++) { t.record("feature", "claude", "finish"); t.record("feature", "codex", "none"); }
  const r = t.rank("feature", [{ target: "codex", agent: "codex" }, ...["a", "b", "c"].map((x) => ({ target: x, agent: "claude" }))]);
  assert.equal(r.reason?.match(/claude/g)?.length, 1, `said once: ${r.reason}`);
  assert.doesNotMatch(r.reason, /\(s\)/);
  const e = (id) => ({ id, adapter: id, model: null }), two = { order: [e("claude"), e("codex")], more: [], checkOnly: [] };
  assert.match(listText(two), /may start with another of these/);
  assert.doesNotMatch(listText({ ...two, yours: true }), /may start with another/);
});

test("a mistyped command gets one short answer; help all points to notify setup", () => {
  const home = tmp("finds-cli-"); mkdirSync(join(home, "p"));
  const cli = (...a) => { const r = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url)), ...a], { cwd: join(home, "p"), encoding: "utf8", timeout: 60000, env: { ...process.env, HOME: home, USERPROFILE: home, CLI_BATON_NO_TIP: "1" } }); return { code: r.status, out: r.stdout + r.stderr }; };
  const bad = cli("statsu");
  assert.equal(bad.code, 2);
  assert.match(bad.out, /^There is no command "statsu"\. Did you mean `cli-baton status`\?/);
  assert.ok(bad.out.trim().split("\n").length <= 3, bad.out);
  assert.match(cli("teleport").out, /^There is no command "teleport"\.\n/);
  const all = cli("help", "all").out;
  assert.match(all, /cli-baton notify setup/); assert.doesNotMatch(all, /CLI_BATON_NTFY/);
});
