// A stand-in for cli-baton's entry, for the app's CI checks (D-331): it starts a detached Node process
// the way the dashboard and the watcher start a relay, writes that process's id to a file, then runs
// as the real cli-baton (dashboard) or idles (watch). The check then quits or kills the app and looks
// whether those "relays" still run, as a real relay must.
//   CLI_BATON_STAND_IN_REAL  the real bin/cli-baton.js
//   CLI_BATON_STAND_IN_PIDS  a folder for <command>.pid
//   CLI_BATON_STAND_IN_DELAY_MS  how long the dashboard waits before it starts (a slow first start)
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [, self, command] = process.argv;
if (command === "--relay") {
  setInterval(() => {}, 60_000);
} else {
  const pids = process.env.CLI_BATON_STAND_IN_PIDS;
  mkdirSync(pids, { recursive: true });
  // The Mac app's number (D-390): the real dashboard and watcher take it out before they start a relay, and end
  // with the app; the Windows app sets none and uses a job object.
  const parent = process.env.CLI_BATON_PARENT_PID;
  delete process.env.CLI_BATON_PARENT_PID;
  const relay = spawn(process.execPath, [self, "--relay"], { stdio: "ignore", detached: true, windowsHide: true });
  relay.unref();
  writeFileSync(join(pids, `${command}.pid`), String(relay.pid));
  if (parent) process.env.CLI_BATON_PARENT_PID = parent;
  // A slow first start (found by hand: an empty dark window for about 6 seconds): the dashboard waits first.
  if (command === "dashboard" && process.env.CLI_BATON_STAND_IN_DELAY_MS) await new Promise((r) => setTimeout(r, Number(process.env.CLI_BATON_STAND_IN_DELAY_MS)));
  if (command === "dashboard" || parent) await import(pathToFileURL(process.env.CLI_BATON_STAND_IN_REAL).href);
  else setInterval(() => {}, 60_000);
}
