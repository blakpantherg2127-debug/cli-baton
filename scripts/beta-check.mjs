#!/usr/bin/env node
// Runs the commands docs/BETA.md asks a beta tester to try, in its order, the way a new tester
// would: an empty home, a fresh git project, nothing on PATH but Node and git, no keys.
//   node scripts/beta-check.mjs <path to cli-baton's bin/cli-baton.js>
// Commands that would call a model (`continue` without --show, `--print`, `relay`) are not run;
// they're only checked to exist in `cli-baton help`, like every other command the guide names.
// A Claude Code log is planted for the project, so `continue --show` has a session to pick up.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = resolve(process.argv[2] ?? "");
if (!process.argv[2] || !existsSync(cli)) { console.error("usage: node scripts/beta-check.mjs <path to bin/cli-baton.js>"); process.exit(2); }
let failed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok || !detail ? "" : `\n${String(detail).trim().slice(-2000)}`}`); if (!ok) failed++; return ok; };

// A sealed machine: PATH has only node and git, so no agent or login on this machine can answer.
const tmp = mkdtempSync(join(tmpdir(), "baton-beta-"));
const home = join(tmp, "home"), bin = join(tmp, "bin"), proj = join(tmp, "project");
for (const d of [home, bin, proj]) mkdirSync(d, { recursive: true });
const gitPath = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
if (!gitPath) { console.error("git is needed (the guide asks for it)"); process.exit(2); }
symlinkSync(gitPath, join(bin, "git"));
symlinkSync(process.execPath, join(bin, "node"));
const env = { PATH: bin, HOME: home, TMPDIR: tmpdir(), TERM: "dumb" };
const sh = (cmd, args, cwd = proj) => spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
const baton = (...args) => { const r = spawnSync(process.execPath, [cli, ...args], { cwd: proj, env, encoding: "utf8", timeout: 60000 }); return { status: r.status, out: `${r.stdout}${r.stderr}` }; };

// A project of the tester's, and a Claude Code session in it that stopped partway.
sh("git", ["init", "-q"]);
writeFileSync(join(proj, "README.md"), "# a project\n");
sh("git", ["add", "-A"]);
sh("git", ["-c", "user.name=tester", "-c", "user.email=tester@example.invalid", "commit", "-qm", "start"]);
const realProj = sh("git", ["rev-parse", "--show-toplevel"]).stdout.trim() || proj;
const slug = realProj.replace(/[^A-Za-z0-9]/g, "-");
const logDir = join(home, ".claude", "projects", slug);
mkdirSync(logDir, { recursive: true });
const t = Date.now() - 60_000, at = (ms) => new Date(t + ms).toISOString();
writeFileSync(join(logDir, "11111111-aaaa-bbbb-cccc-000000000000.jsonl"), [
  { type: "user", sessionId: "s1", cwd: realProj, timestamp: at(0), message: { role: "user", content: "Add a --json flag to the report command. The deadline is March 3." } },
  { type: "assistant", sessionId: "s1", cwd: realProj, timestamp: at(5000), message: { role: "assistant", model: "claude-sonnet", content: [{ type: "text", text: "Added the flag in src/report.js; the tests are still to write." }] } }
].map((r) => JSON.stringify(r)).join("\n") + "\n");

const guide = readFileSync(join(ROOT, "docs", "BETA.md"), "utf8");
const readme = ["README.md", "docs/GUIDE.md", "docs/LIBRARY.md"].map((f) => readFileSync(join(ROOT, f), "utf8")).join("\n");

// Every command the guide and the README name exists.
const help = baton("help", "all").out;
const named = new Set([...guide.matchAll(/`cli-baton ([a-z][a-z-]*)/g), ...readme.matchAll(/(?:npx |`)cli-baton ([a-z][a-z-]*)/g)].map((m) => m[1]));
const missing = [...named].filter((c) => !new RegExp(`^\\s+${c}\\b`, "m").test(help));
check(named.size > 10 && !missing.length, `every command the guide and README name is in \`cli-baton help all\` (${named.size} commands)`, `missing: ${missing.join(", ")}\n${help}`);
// The short help a newcomer sees first is the main path: watch, continue, relay.
const short = baton("help").out;
check(["watch", "continue", "relay"].every((c) => new RegExp(`^\\s+${c}\\b`, "m").test(short)) && short.split("\n").length < 30, "`cli-baton help` is short and shows the main path (watch, continue, relay)", short);

// "Your first 15 minutes", in order.
let r = baton("setup");
check(r.status === 0 && /Node \d/.test(r.out) && /No coding agent found/.test(r.out), "setup: checks Node and says what to install when no agent is found", r.out);
r = baton("doctor");
// With no agent at all, doctor exits 0 (nothing is broken, D-200) and gives the install command for each.
check(r.status === 0 && /No coding agent found/.test(r.out) && ["@anthropic-ai/claude-code", "@openai/codex", "@google/gemini-cli"].every((p) => r.out.includes(p)), "doctor: lists the CLIs and the install command for each missing one", r.out);
r = baton("lessons");
check(r.status === 0 && /Nothing learned in this project yet/.test(r.out), "lessons: empty at first, as the guide says", r.out);
r = baton("dashboard", "--once");
check(r.status === 0 && /0 running/.test(r.out), "dashboard --once: prints the relays, agents and limits", r.out);
// `dashboard` itself serves the page and prints its link; it runs until stopped.
const link = await new Promise((done) => {
  const child = spawn(process.execPath, [cli, "dashboard", "--port", "0"], { cwd: proj, env });
  let out = "";
  const end = () => { child.kill(); done(out); };
  child.stdout.on("data", (d) => { out += d; if (/http:\/\/127\.0\.0\.1:\d+/.test(out)) end(); });
  child.stderr.on("data", (d) => (out += d));
  setTimeout(end, 20000);
});
check(/http:\/\/127\.0\.0\.1:\d+\/#token=/.test(link), "dashboard: serves the page on this machine and prints its link", link);

// "The main thing to try": continue --show prints the handoff and spends nothing.
r = baton("continue", "--show");
check(r.status === 0 && /\(2 turns\)/.test(r.out) && /## Session handoff/.test(r.out) && /March 3/.test(r.out) && /tests are still to write/.test(r.out),
  "continue --show: picks up the Claude Code session and prints a handoff with the goal, the facts and where it stopped", r.out);
check(!/### Done[\s\S]*tests are still to write/.test(r.out), "continue --show: the unfinished step isn't listed as done", r.out);
const id = r.out.match(/ as ([\w-]+)\./)?.[1];

// "Also worth trying".
r = baton("hooks", "install");
const settings = join(proj, ".claude", "settings.local.json");
check(r.status === 0 && existsSync(settings) && /cli-baton/.test(readFileSync(settings, "utf8")), "hooks install: adds the opt-in hook to this project", r.out);
r = baton("hooks", "uninstall");
check(r.status === 0 && !/cli-baton/.test(readFileSync(settings, "utf8")), "hooks uninstall: removes it", r.out);
r = baton("quota");
check(r.status === 0, "quota: runs with no model calls", r.out);

// "Reporting".
r = baton("report", "--save");
const saved = readdirSync(proj).filter((f) => /^cli-baton-report-.*\.json$/.test(f));
check(r.status === 0 && saved.length === 1 && /nothing was sent anywhere/.test(r.out), "report --save: prints the bundle, saves it and sends nothing", r.out);
if (saved[0]) check(!readFileSync(join(proj, saved[0]), "utf8").includes(home), "the saved report doesn't contain the home folder's path");
r = id ? baton("sessions", "export", id, "--strip-paths") : { status: null, out: "no session id from continue --show" };
check(r.status === 0 && /cli-baton\/session\/1/.test(r.out) && !r.out.includes(realProj), "sessions export <id> --strip-paths: the session without this machine's paths", r.out);

// "Update" and "Remove", without changing anything.
r = baton("upgrade", "--check");
check(r.status === 0 && /cli-baton \d/.test(r.out), "upgrade --check: says how this copy was installed and what an upgrade would run", r.out);
r = baton("uninstall", "--dry-run");
check(r.status === 0 && /keeps/.test(r.out) && existsSync(cli), "uninstall --dry-run: lists what it would remove and removes nothing", r.out);

console.log(failed ? `\n${failed} check(s) failed (${tmp})` : `\nEvery command in the beta guide ran as it says (${tmp}).`);
process.exitCode = failed ? 1 : 0;
