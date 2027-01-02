// After the computer sleeps, and across a clock change: a relay waiting for a reset carries on soon after the
// reset, even when the computer slept through it, and reset times stay right across summer time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createGateway } from "../src/index.js";
import { GatewayError } from "../src/errors.js";
import { relay } from "../src/relay.js";

function git(dir, ...a) { return execFileSync("git", a, { cwd: dir, encoding: "utf8" }); }
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "cb-sleep-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length;\nif (n >= 3) { console.log('# pass 1\\n# fail 0'); } else { console.log('not ok 1 - needs 3 steps, has ' + n + '\\n# pass 0\\n# fail 1'); process.exit(1); }\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "init");
  return dir;
}
function agent(id, { wallAfter, resetIn, clock, onTurn = () => {} }) {
  let turns = 0;
  return {
    id, kind: "cli", reset() { wallAfter = Infinity; },
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      if (turns >= wallAfter) throw new GatewayError(`${id}: usage limit reached`, { code: "QUOTA_LIMIT", untilMs: clock.t + resetIn });
      turns++;
      onTurn();
      const f = join(req.cwd, "steps.txt");
      writeFileSync(f, `${readFileSync(f, "utf8")}${id} step\n`);
      return { text: `${id} wrote a step`, usage: { input: 10, output: 5 } };
    }
  };
}

test("a relay waiting for a reset carries on soon after the computer wakes from sleeping through it", async () => {
  // The clock moves on its own, and jumps by three hours while the relay waits: the computer slept. A timer
  // alone doesn't count time asleep on Linux or macOS, so the relay would wait its whole hour again.
  const clock = { t: Date.now(), off: 0 };
  const now = () => Date.now() + clock.off;
  Object.defineProperty(clock, "t", { get: now });
  let sleptAt = null, carriedOnAt = null;
  const onTurn = () => { if (sleptAt && !carriedOnAt) carriedOnAt = Date.now(); };
  const aa = agent("aa", { wallAfter: 1, resetIn: 2 * 3600000, clock, onTurn }), bb = agent("bb", { wallAfter: 1, resetIn: 3600000, clock, onTurn });
  const dir = repo();
  const gw = await createGateway({ adapters: [aa, bb], detect: false, now, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" }, bb: { adapter: "bb", provider: "bb" } } } });
  const ac = new AbortController(), giveUp = setTimeout(() => ac.abort(), 90000);
  const waiting = setInterval(() => {
    try { if (JSON.parse(readFileSync(join(dir, ".clibaton", "relay.json"), "utf8")).waitingUntil && sleptAt == null) { sleptAt = Date.now(); clock.off += 3 * 3600000; bb.reset(); } } catch { /* not yet */ }
  }, 50);
  try {
    const r = await relay(gw, { verifyRequirements: false, out: { write() {} }, info: () => {}, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], now, signal: ac.signal, wakeCheckMs: 200 });
    assert.ok(sleptAt, "the relay waited for a reset");
    assert.equal(r.status, "done", `it carried on and finished (${r.status})`);
    assert.ok(carriedOnAt - sleptAt < 10000, `it carried on ${carriedOnAt - sleptAt} ms after waking`);
  } finally { clearInterval(waiting); clearTimeout(giveUp); await gw.close(); }
});

test("reset times read from an agent's words stay right across summer time", () => {
  // In a child with its own time zone: the clock times agents say are local.
  const errors = fileURLToPath(new URL("../src/errors.js", import.meta.url));
  const run = (tz, text, now) => Number(execFileSync(process.execPath, ["--input-type=module", "-e", `import { parseResetTime } from ${JSON.stringify("file:///" + errors.replace(/\\/g, "/").replace(/^\//, ""))}; process.stdout.write(String(parseResetTime(${JSON.stringify(text)}, new Date(${JSON.stringify(now)}))));`], { env: { ...process.env, TZ: tz }, encoding: "utf8" }));
  // The night clocks go forward in Chicago (2027-03-14, 2 AM becomes 3 AM).
  assert.equal(run("America/Chicago", "Claude AI usage limit reached · resets 5:10am", "2027-03-14T05:00:00Z"), Date.parse("2027-03-14T10:10:00Z"), "5:10 AM summer time, the morning after");
  assert.equal(run("America/Chicago", "You've hit your usage limit. Try again in 2h.", "2027-03-14T07:30:00Z"), Date.parse("2027-03-14T09:30:00Z"), "two real hours, across the change");
  // The night they go back (2027-11-07, 2 AM becomes 1 AM).
  assert.equal(run("America/Chicago", "Claude AI usage limit reached · resets 5:10am", "2027-11-07T04:00:00Z"), Date.parse("2027-11-07T11:10:00Z"), "5:10 AM winter time, the morning after");
  assert.equal(run("Europe/Berlin", "You've hit your usage limit. Try again at 4:42 AM.", "2027-03-28T00:30:00Z"), Date.parse("2027-03-28T02:42:00Z"), "Berlin's change night");
});

test("a wait for a time that isn't a number ends at once, instead of looking again every millisecond", async () => {
  const { sleepUntil } = await import("../src/sleep-until.js");
  let looks = 0;
  const t = Date.now();
  await Promise.race([sleepUntil(NaN, null, { now: () => { looks++; return Date.now(); }, stepMs: 1000 }), new Promise((r) => setTimeout(r, 500))]);
  assert.ok(looks <= 2, `it looked at the clock ${looks} times in ${Date.now() - t} ms`);
});
