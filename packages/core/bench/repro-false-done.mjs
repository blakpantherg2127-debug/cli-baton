// The two false dones from D-142, reproduced with stand-in agents: no model, no sign-in, no cost.
// A repo exports add(); the goal asks for multiply(); the agent answers "Done." without editing,
// and the project's own tests (add only) pass. With --review:
//   1. no other agent can review it;
//   2. the reviewer still rejects after the last round.
// A correct relay says neither is done. Run it against any cli-baton checkout to compare:
//   node packages/core/bench/repro-false-done.mjs                 (this checkout)
//   node packages/core/bench/repro-false-done.mjs ..\cli-baton    (another one, e.g. 3e48b60)
// It prints each relay's status, its exit code where the checkout has one, and its summary,
// and exits 1 when either relay said done.
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const root = resolve(process.argv[2] ?? join(import.meta.dirname, "..", "..", ".."));
const core = existsSync(join(root, "packages", "core", "src")) ? join(root, "packages", "core") : root;
const load = (f) => import(pathToFileURL(join(core, "src", f)).href);
const { createGateway } = await load("index.js");
const R = await load("relay.js");

const GOAL = "Add a multiply(a, b) function to math.js that returns the product of a and b, and export it.";
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "repro-false-done-"));
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "Repro"); git(dir, "config", "user.email", "repro@example.invalid");
  writeFileSync(join(dir, "math.js"), "function add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n");
  writeFileSync(join(dir, "test.js"), "const { add } = require('./math');\nif (add(2, 3) !== 5) { console.log('not ok 1 - add\\n# pass 0\\n# fail 1'); process.exit(1); }\nconsole.log('ok 1 - add\\n# pass 1\\n# fail 0');\n");
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "init");
  return dir;
}
// Says it's done and edits nothing; asked to check its own work, it vouches with a quote that isn't there.
const lazy = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
  async invoke(req) {
    if (req.schema) return { text: JSON.stringify({ requirements: [{ id: "R1", met: true, evidence: [{ file: "math.js", line: 5, quote: "module.exports = { add, multiply };" }] }], approve: true, issues: [] }), usage: { input: 1, output: 1 } };
    return { text: "Done. multiply() is in math.js.", usage: { input: 1, output: 1 } };
  } });
const rejecting = (id) => ({ id, kind: "cli", capabilities: () => ({ agentMode: false, structuredOutput: "prompt" }),
  async invoke() { return { text: JSON.stringify({ requirements: [{ id: "R1", met: false, missing: "multiply is not defined" }], approve: false, issues: ["multiply() is missing from math.js"] }), usage: { input: 1, output: 1 } }; } });

async function scenario(name, adapters, extra) {
  const dir = repo(), clock = { t: Date.parse("2026-12-18T05:00:00Z") };
  const gw = await createGateway({ adapters, detect: false, now: () => clock.t, stateDir: join(dir, ".clibaton"), sharedStateDir: false,
    config: { targets: Object.fromEntries(adapters.map((a) => [a.id, { adapter: a.id, provider: a.id }])) } });
  try {
    const r = await R.relay(gw, { out: { write() {} }, info() {}, cwd: dir, goal: GOAL, verify: "node test.js", review: true, now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, ...extra });
    const code = R.exitCodeFor ? ` (exit ${R.exitCodeFor(r.status)})` : "";
    console.log(`${name}: ${r.status}${code}\n  ${(R.readRelay(gw).summary ?? "").replace(/\n/g, "\n  ")}\n`);
    return r.status;
  } finally { await gw.close(); }
}

console.log(`cli-baton at ${core} (${git(core, "rev-parse", "--short", "HEAD")})\n`);
const a = await scenario("1. --review, no other agent can review", [lazy("aa")], {});
const b = await scenario("2. --review, rejected after the last round", [lazy("aa"), rejecting("rev")], { on: ["aa"], reviewRounds: 2 });
const bad = [a, b].filter((s) => s === "done").length;
console.log(bad ? `FALSE DONE in ${bad} of 2` : "Neither is done: correct");
process.exit(bad ? 1 : 0);
