#!/usr/bin/env node
// Runs node --test with cli-baton's machine-wide state folder pointed at a temp folder, so the
// test suite never writes into yours: relay events, the relay registry, cooldowns, what was
// learned. Before this, `npm test` on a developer's machine left test relays in their real
// events.jsonl, which then showed on their dashboard and in `cli-baton report`.
// Usage: node scripts/run-tests.mjs [node --test options and files]
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "cli-baton-test-state-"));
const env = { ...process.env, XDG_STATE_HOME: join(root, "state"), LOCALAPPDATA: join(root, "local") };
delete env.NODE_TEST_CONTEXT; // started from inside a test, it still runs as a test run of its own
// macOS keeps it under ~/Library/Caches, which only HOME moves; Windows under %USERPROFILE%\.cli-baton
// (D-192). Tests that need a home set their own. A CLI_BATON_STATE_DIR of yours would win: drop it.
delete env.CLI_BATON_STATE_DIR;
if (process.platform === "darwin") env.HOME = join(root, "home");
if (process.platform === "win32") env.USERPROFILE = join(root, "home");
for (const d of [env.XDG_STATE_HOME, env.LOCALAPPDATA, ...(process.platform === "darwin" ? [env.HOME] : []), ...(process.platform === "win32" ? [env.USERPROFILE] : [])]) mkdirSync(d, { recursive: true });
const child = spawn(process.execPath, ["--test", ...process.argv.slice(2)], { stdio: "inherit", env });
const done = (code) => { try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } process.exit(code ?? 1); };
child.on("exit", (code, signal) => done(signal ? 1 : code));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
