#!/usr/bin/env node
// Runs node --test with cli-baton's machine-wide state folder pointed at a temp folder, so the
// test suite never writes into yours: relay events, the relay registry, cooldowns, what was
// learned. Before this, `npm test` on a developer's machine left test relays in their real
// events.jsonl, which then showed on their dashboard and in `cli-baton report`.
// Usage: node scripts/run-tests.mjs [node --test options and files]
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";

const root = mkdtempSync(join(tmpdir(), "cli-baton-test-state-"));
const env = { ...process.env, XDG_STATE_HOME: join(root, "state"), LOCALAPPDATA: join(root, "local") };
// The Claude and Codex desktop apps carry real agents of their own (D-262).
env.CLI_BATON_NO_APP_COPIES = "1";
delete env.NODE_TEST_CONTEXT;
// No real agent can be reached from a test (D-209): a test that spawned the CLI with the developer's
// environment ran real Codex and Gemini turns on a machine that has them, and CI never shows it, having
// none. So the suite runs as CI does: folders holding an agent CLI leave PATH, agent overrides the
// developer set are dropped (tests point them at the fakes themselves), and API keys go.
const AGENT_CLIS = ["claude", "codex", "gemini", "agy", "opencode", "pi"];
const EXTS = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat", ".ps1"] : [""];
const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
const dirs = String(env[pathKey] ?? "").split(delimiter).filter(Boolean);
const withAgent = dirs.filter((d) => AGENT_CLIS.some((a) => EXTS.some((e) => existsSync(join(d, a + e)))));
env[pathKey] = dirs.filter((d) => !withAgent.includes(d)).join(delimiter);
for (const k of Object.keys(env)) if (/^(CLAUDE|CODEX|GEMINI_CLI|AGY|OPENCODE|PI)_BIN$/.test(k) || /_API_KEY$|^ANTHROPIC_AUTH_TOKEN$/.test(k)) delete env[k];
if (withAgent.length) console.log(`# test runner: ${withAgent.length} folder(s) with an agent CLI left off PATH, so no test can reach a real agent`); // started from inside a test, it still runs as a test run of its own
// macOS keeps it under ~/Library/Caches, which only HOME moves; Windows under %USERPROFILE%\.cli-baton
// (D-192). Tests that need a home set their own. A CLI_BATON_STATE_DIR of yours would win: drop it.
delete env.CLI_BATON_STATE_DIR;
// Your own settings and notification keys (D-266) are in a config folder: the tests get one of their own.
delete env.CLI_BATON_CONFIG_DIR;
// A relay holds the computer awake (D-322): the suite's hundreds of relays don't hold yours, and don't print that it can't.
env.CLI_BATON_KEEP_AWAKE = "off";
env.XDG_CONFIG_HOME = join(root, "config");
// OpenCode keeps its sessions there: no test reads yours.
env.XDG_DATA_HOME = join(root, "data");
if (process.platform === "darwin") env.HOME = join(root, "home");
if (process.platform === "win32") env.USERPROFILE = join(root, "home");
// Windows keeps the login folder there: a test read whether this computer's own watcher starts relays (D-289).
if (process.platform === "win32") { env.APPDATA = join(root, "roaming"); mkdirSync(join(env.APPDATA, "npm"), { recursive: true }); }
for (const d of [env.XDG_STATE_HOME, env.LOCALAPPDATA, ...(process.platform === "darwin" ? [env.HOME] : []), ...(process.platform === "win32" ? [env.USERPROFILE] : [])]) mkdirSync(d, { recursive: true });
const child = spawn(process.execPath, ["--test", ...process.argv.slice(2)], { stdio: "inherit", env });
const done = (code) => { try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } process.exit(code ?? 1); };
child.on("exit", (code, signal) => done(signal ? 1 : code));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
