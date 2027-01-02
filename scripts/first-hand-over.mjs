#!/usr/bin/env node
// A first hand-over on the command line, as a newcomer meets it after the install line (D-380):
// `cli-baton doctor`, then Claude Code stops at its limit in a project, `cli-baton relay --pickup`
// hands the task to Codex, the work is on its own branch, and `cli-baton back` says what happened.
// Stand-in agents (the engine's src/testing/fake-cli.mjs) play Claude Code and Codex, in the home this
// runs in, so run it with a temporary HOME. It fails with what a person would have been stuck on.
//
//   node scripts/first-hand-over.mjs <the cli-baton command> <a folder for the project> [--name <project folder>]
//     [--log-path as-is|nfc|nfd|var|case]   how Claude Code's log writes the project's path: on a Mac the same
//     folder can be written with its accents composed or not, through /var or /private/var, and in another case.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, realpathSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv.splice(i, 2)[1] : dflt; };
const name = opt("--name", "shop"), logPath = opt("--log-path", "as-is");
const [cmd, where] = argv;
if (!cmd || !where) { console.error("usage: first-hand-over.mjs <the cli-baton command> <a folder for the project>"); process.exit(2); }
let failed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok || !detail ? "" : `\n${String(detail).trim().slice(-3000)}`}`); if (!ok) failed++; return ok; };

mkdirSync(where, { recursive: true });
const root = realpathSync(where), project = join(root, name), fakeState = join(root, "fake");
for (const d of [project, fakeState]) mkdirSync(d, { recursive: true });
const fake = join(ROOT, "packages", "core", "src", "testing", "fake-cli.mjs");
const env = {
  ...process.env, CLI_BATON_NO_APP_COPIES: "1", CLI_BATON_NO_TIP: "1", NO_COLOR: "1",
  CLAUDE_BIN: fake, CODEX_BIN: fake, FAKE_CLI_STATE: fakeState, FAKE_CLI_SCENARIO: join(root, "scenario.json")
};
for (const k of ["AGY_BIN", "GEMINI_CLI_BIN", "OPENCODE_BIN", "PI_BIN", "FAKE_CLI_KIND"]) delete env[k];
const home = env.HOME;
if (!home || !existsSync(home)) { console.error("HOME has to be a folder (a temporary one)"); process.exit(2); }

// Claude Code is at its limit. Codex adds a line to the project, and when asked to check the work it
// quotes that line for the one requirement, as a real agent would.
const verdict = { requirements: [{ id: "R1", met: true, evidence: [{ file: "notes.txt", line: 1, quote: "fake step" }] }], approve: true, issues: [] };
writeFileSync(env.FAKE_CLI_SCENARIO, JSON.stringify({ claude: { default: "quota" }, codex: { default: { mode: "ok", append: "notes.txt", text: JSON.stringify(verdict) } } }));
const run = (file, args, cwd = project) => { const r = spawnSync(file, args, { cwd, env, encoding: "utf8", timeout: 300000 }); return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}` }; };
const git = (...a) => { const r = run("git", a); if (r.status) throw new Error(`git ${a.join(" ")}: ${r.out}`); return r.out.trim(); };
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "shop-test", private: true, scripts: { test: "node test.js" } }, null, 2));
writeFileSync(join(project, "test.js"), "console.log('ok 1 - checkout shows a date'); console.log('# pass 1'); console.log('# fail 0');\n");
git("init", "-q"); git("add", "-A"); git("-c", "user.name=shop", "-c", "user.email=shop@example.invalid", "commit", "-qm", "start");
const start = git("rev-parse", "--abbrev-ref", "HEAD");

// A Claude Code session in it that stopped at its five-hour limit a minute ago. Claude Code names the
// folder after the project's path as Node sees it (on a Mac, /var is /private/var).
const real = run(process.execPath, ["-e", "process.stdout.write(process.cwd())"]).out || project;
const top = { "as-is": real, nfc: real.normalize("NFC"), nfd: real.normalize("NFD"), var: real.replace(/^\/private\/var\//, "/var/"), case: real.replace(/[^/]+$/, (b) => b.toUpperCase() === b ? b.toLowerCase() : b.toUpperCase()) }[logPath];
if (top == null) { console.error(`--log-path is as-is, nfc, nfd, var or case`); process.exit(2); }
if (logPath !== "as-is") console.log(`Claude Code's log writes the project as ${JSON.stringify(top)} (the folder is ${JSON.stringify(real)})`);
const logDir = join(home, ".claude", "projects", top.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(logDir, { recursive: true });
const t = Date.now() - 60000, iso = (x) => new Date(x).toISOString(), sid = "f1r57000-0000-4000-8000-000000000001";
writeFileSync(join(logDir, `${sid}.jsonl`), [
  { type: "user", sessionId: sid, cwd: top, timestamp: iso(t - 600000), message: { role: "user", content: "Show the delivery date at checkout." } },
  { type: "assistant", sessionId: sid, cwd: top, timestamp: iso(t), error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.round((t + 3 * 3600000) / 1000) }, message: { role: "assistant", content: [{ type: "text", text: "Claude usage limit reached" }] } }
].map((r) => JSON.stringify(r)).join("\n") + "\n");

let r = run(cmd, ["doctor"]);
check(r.status === 0 && /claude/i.test(r.out) && /codex/i.test(r.out), "doctor finds both agents", r.out);

r = run(cmd, ["relay", "--pickup"]);
console.log(r.out.split("\n").map((l) => `    ${l}`).join("\n"));
check(r.status === 0 && /Done in \d+ turn/.test(r.out), "relay --pickup: Codex finishes what Claude Code was doing", r.out);
const branch = git("rev-parse", "--abbrev-ref", "HEAD");
check(branch !== start && /^baton\/relay-/.test(branch), `the work is on a branch of its own (${branch})`);
check(/fake step/.test(run("git", ["show", `${branch}:notes.txt`]).out), "the branch has Codex's change");
check(!/fake step/.test(run("git", ["show", `${start}:notes.txt`]).out), `${start} is as it was until the work is kept`);

r = run(cmd, ["back"]);
check(r.status === 0 && /codex/i.test(r.out), "back: says what the other agent did", r.out);

console.log(failed ? `\n${failed} check(s) failed: a newcomer would have been stuck there.` : "\nA first hand-over works as a newcomer meets it.");
process.exit(failed ? 1 : 0);
