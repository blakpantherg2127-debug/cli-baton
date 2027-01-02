// OpenCode at a limit that says when to come back (D-412): it waits that long by itself, hours at times, and says so
// only in its log. A relay that gave it work waited with it, and still called it ready.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway } from "../src/index.js";
import { refusalLine } from "../src/opencode-log.js";

// As OpenCode 1.18.18 writes them, asked by a company that answered 429.
const line = (said, { small = false, agent = "build", mode = "primary", kind = "AI_APICallError" } = {}) => `timestamp=2027-01-02T16:56:12.948Z level=ERROR run=8d48f22f message="stream error" providerID=opencode modelID=glm-5 session.id=ses_d28ab7528ffeFb5a5WhfG1Vx60 small=${small} agent=${agent} mode=${mode} error.error=${JSON.stringify(`${kind}: ${said}`)}`;

test("a line of OpenCode's log: which session was refused, on which model, and what was said", () => {
  assert.deepEqual(refusalLine(line("The usage limit has been reached")), { ts: Date.parse("2027-01-02T16:56:12.948Z"), sessionId: "ses_d28ab7528ffeFb5a5WhfG1Vx60", model: "opencode/glm-5", text: "The usage limit has been reached" });
  assert.equal(refusalLine(line('Model "x" is\nbusy', { agent: "explore", mode: "subagent" })).text, 'Model "x" is\nbusy', "a helper agent's too: the one who asked it waits");
  assert.equal(refusalLine(line("Failed after 3 attempts.", { small: true, agent: "title", kind: "AI_RetryError" })), null, "the session's title is no work");
  for (const l of ["", "timestamp=2027-01-02T16:56:12.349Z level=INFO run=8d48f22f message=loop session.id=ses_1 step=0", "stream error"]) assert.equal(refusalLine(l), null, l);
});

/** A gateway whose OpenCode is a small program: `says` is what it logs, `then` what follows after `after` ms. */
async function withOpenCode({ says, then = "nothing", after = 0, waitMs }, use) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "oc-waits-"))), bin = join(dir, "opencode.mjs");
  writeFileSync(bin, `import { appendFileSync } from "node:fs";
const a = process.argv.slice(2);
if (a.includes("--version")) { console.log("1.18.18"); process.exit(0); }
if (a.includes("--help")) { console.log("--format  format: default (formatted) or json (raw JSON events)\\n--auto\\n--title\\n--agent\\n--print-logs  print logs to stderr\\n--log-level  log level"); process.exit(0); }
appendFileSync(${JSON.stringify(join(dir, "calls.txt"))}, process.pid + " " + a.join(" ") + "\\n");
if (a.includes("--print-logs")) process.stderr.write(${JSON.stringify(says + "\n")});
setTimeout(() => {
  if (${JSON.stringify(then)} === "nothing") return;
  console.log(JSON.stringify({ type: "text", sessionID: "ses_1", part: { messageID: "m", text: "Done." } }));
  console.log(JSON.stringify({ type: "step_finish", sessionID: "ses_1", part: { tokens: { input: 5, output: 2 } } }));
  process.exit(0);
}, ${after});
setTimeout(() => process.exit(3), 20000);
`);
  const gw = await createGateway({
    cwd: dir, detect: false, config: { targets: { opencode: { adapter: "opencode", bin, model: "opencode/glm-5" } } },
    env: { ...process.env, HOME: dir, USERPROFILE: dir, CLI_BATON_STATE_DIR: join(dir, "state"), CLI_BATON_CONFIG_DIR: join(dir, "config"), CLI_BATON_OPENCODE_WAIT_MS: String(waitMs) }
  });
  try { return await use(gw, () => readFileSync(join(dir, "calls.txt"), "utf8").trim().split("\n")); } finally { await gw.close(); }
}
const work = (gw) => gw.run("@opencode", "Go on.", { mode: "agent", cwd: gw.cwd ?? process.cwd(), allowEdits: true });

test("told to come back in hours, its work ends there and it rests, so another agent can go on", async () => {
  await withOpenCode({ says: line("The usage limit has been reached"), waitMs: 400 }, async (gw, calls) => {
    const t = Date.now();
    await assert.rejects(work(gw), (e) => e.attempts?.[0]?.code === "QUOTA_LIMIT" && /The usage limit has been reached/.test(e.attempts[0].reason));
    assert.ok(Date.now() - t < 10000, `it took ${Date.now() - t} ms`);
    assert.equal(gw.status().targets.find((x) => x.target === "opencode").state, "cooling");
    assert.match(calls()[0], /--print-logs --log-level ERROR/);
    const pid = Number(calls()[0].split(" ")[0]);
    assert.throws(() => process.kill(pid, 0), "and it is stopped: it would go on by itself hours later, in the same folder");
  });
});

test("OpenCode's own short waits are left to it, and so is a wait that isn't for a limit", async () => {
  for (const [says, waitMs, after] of [[line("The usage limit has been reached"), 2500, 600], [line("Too Many Requests"), 500, 1400], [line("Failed after 3 attempts. Last error: The usage limit has been reached", { small: true, agent: "title" }), 300, 1200]]) {
    await withOpenCode({ says, then: "goes on", after, waitMs }, async (gw) => assert.equal((await work(gw)).text, "Done.", says));
  }
});
