// D-390: the Mac app's dashboard and watcher end when the app ends, also when it is killed; a relay they start
// doesn't get the app's number, so it carries on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 100)); } return f(); };

test("the dashboard ends within a few seconds of the app it was started for, and its own children don't get the app's number", { skip: process.platform === "win32" && "the Windows app uses a job object" }, async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "app-parent-")));
  // A stand-in for the app: a process that ends when told.
  const app = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const env = { ...process.env, HOME: home, CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "cfg"), CLI_BATON_PARENT_PID: String(app.pid), CLI_BATON_NO_APP_COPIES: "1" };
  const dash = spawn(process.execPath, [CLI, "dashboard", "--port", "0"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  dash.stdout.on("data", (d) => (out += d));
  try {
    assert.ok(await until(() => /127\.0\.0\.1:\d+/.test(out), 30000), "the dashboard started");
    assert.ok(alive(dash.pid), "it runs while the app does");
    app.kill("SIGKILL");
    assert.ok(await until(() => dash.exitCode !== null || !alive(dash.pid), 8000), "it ended after the app was killed");
  } finally { try { dash.kill("SIGKILL"); } catch {} try { app.kill("SIGKILL"); } catch {} }
});

test("the number is taken out of the environment, so what the dashboard starts doesn't end with the app", async () => {
  const src = (await import("node:fs")).readFileSync(CLI, "utf8");
  const i = src.indexOf("process.env.CLI_BATON_PARENT_PID && [\"dashboard\", \"watch\"]");
  assert.ok(i > 0);
  assert.match(src.slice(i, i + 400), /delete process\.env\.CLI_BATON_PARENT_PID/);
});
