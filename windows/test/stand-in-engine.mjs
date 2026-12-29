// A stand-in for cli-baton's entry, for the app's CI checks (D-331): it starts a detached Node process
// the way the dashboard and the watcher start a relay, writes that process's id to a file, then runs
// as the real cli-baton (dashboard) or idles (watch). The check then quits or kills the app and looks
// whether those "relays" still run, as a real relay must.
//   CLI_BATON_STAND_IN_REAL  the real bin/cli-baton.js
//   CLI_BATON_STAND_IN_PIDS  a folder for <command>.pid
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
  const relay = spawn(process.execPath, [self, "--relay"], { stdio: "ignore", detached: true, windowsHide: true });
  relay.unref();
  writeFileSync(join(pids, `${command}.pid`), String(relay.pid));
  if (command === "dashboard") await import(pathToFileURL(process.env.CLI_BATON_STAND_IN_REAL).href);
  else setInterval(() => {}, 60_000);
}
