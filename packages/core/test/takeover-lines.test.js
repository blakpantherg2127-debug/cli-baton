// What a relay prints at the moment it is for: an agent reaches its limit and the next one goes on (D-307).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createGateway, GatewayError } from "../src/index.js";
import { relay, relayPlan, renderPlan } from "../src/relay.js";
import { resetWords, times } from "../src/words.js";

const quiet = { out: { write() {} }, notify() {}, verifyRequirements: false, brief: "off", learn: false };
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "takeover-"));
  const git = (...a) => spawnSync("git", a, { cwd: dir });
  writeFileSync(join(dir, "check.js"), 'process.exit(require("fs").existsSync("done.txt") ? 0 : 1);\n');
  git("init", "-q", "-b", "main"); git("config", "user.name", "t"); git("config", "user.email", "t@example.com"); git("add", "."); git("commit", "-qm", "start");
  return dir;
}
const works = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }), async invoke(req) { writeFileSync(join(req.cwd, "done.txt"), "yes\n"); return { text: "Done." }; } });
const limited = (id, untilMs) => ({ ...works(id), async invoke() { throw new GatewayError("claude returned an error: 429 usage limit reached", { code: "QUOTA_LIMIT", untilMs }); } });
const gateway = (agents, dir) => createGateway({ adapters: agents, detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });

test("an agent at its limit is said in plain words, and so is who carries on", async () => {
  const dir = repo(), until = Date.now() + 3600000, info = [], gw = await gateway([limited("aa", until), works("bb")], dir);
  try {
    const r = await relay(gw, { ...quiet, info: (s) => info.push(s), cwd: dir, goal: "Write done.txt.", verify: "node check.js", on: ["aa", "bb"] });
    assert.equal(r.status, "done");
    const text = info.join("\n");
    assert.ok(text.includes(`  aa hit its usage limit (resets ${resetWords(until)})`), text);
    assert.match(text, /── turn 1 on bb \(carrying on from aa\)/);
    // \b: a branch named by the time (relay-20261229-142922) holds "429" without any error in it.
    assert.doesNotMatch(text, /QUOTA_LIMIT|\b429\b/);
  } finally { await gw.close(); }
});

test("an agent named with --on that can't run is said, with the reason, in the relay and in its plan", async () => {
  const dir = repo(), info = [], gw = await gateway([works("aa"), works("bb")], dir);
  try {
    gw.state.setCooldown(["aa"], { until: Date.now() + 600000, cls: "auth", code: "CLI_NOT_FOUND", reason: "aa not found on PATH", hint: "Install it." });
    const o = { ...quiet, cwd: dir, goal: "Write done.txt.", verify: "node check.js", on: ["aa", "bb"] };
    const plan = renderPlan(await relayPlan(gw, o));
    assert.match(plan, /agents, in order: bb \(--on sets the order; aa can't run: aa not found on PATH\)/);
    const r = await relay(gw, { ...o, info: (s) => info.push(s) });
    assert.equal(r.status, "done");
    assert.equal(info.filter((s) => /aa can't run, so it is left out: aa not found on PATH/.test(s)).length, 1, "once");
    assert.doesNotMatch(info.join("\n"), /bb can't run/);
  } finally { await gw.close(); }
});

test("a reset today is a time, a later one has its day; once, twice, 3 times", () => {
  const now = new Date(2026, 11, 28, 14, 0).getTime();
  assert.equal(resetWords(new Date(2026, 11, 28, 17, 30).getTime(), now), new Date(2026, 11, 28, 17, 30).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
  assert.match(resetWords(new Date(2027, 0, 1, 23, 0).getTime(), now), /\D1\D.*11|1.*23/);
  assert.deepEqual([1, 2, 3].map(times), ["once", "twice", "3 times"]);
});

test("an agent cut off mid-sentence doesn't run into the next line", async () => {
  const dir = repo(); let text = "";
  const cut = { ...works("aa"), capabilities: () => ({ agentMode: true, streaming: true, cost: { billing: "subscription" }, quotaScope: "target" }), async *stream() { yield { type: "text", delta: "Writing the tests first." }; throw new GatewayError("limit", { code: "QUOTA_LIMIT", untilMs: Date.now() + 3600000 }); } };
  const gw = await gateway([cut, works("bb")], dir);
  try {
    const r = await relay(gw, { ...quiet, out: { write: (s) => { text += s; } }, info: (s) => { text += `${s}\n`; }, cwd: dir, goal: "Write done.txt.", verify: "node check.js", on: ["aa", "bb"] });
    assert.equal(r.status, "done");
    assert.match(text, /Writing the tests first\.\n/);
  } finally { await gw.close(); }
});
