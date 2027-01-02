// For CI on a Mac or Windows: cli-baton's own notification goes through its app, and is shown exactly once (D-396).
// The app, asked alone, says whether the system took it (0) or doesn't allow its notifications (3). Then cli-baton
// itself, told where the app is: through the app, and shown again the old way only when the app couldn't.
//   node scripts/notify-check.mjs <the app's program> [yes | no | waiting]
// On a Mac nobody can answer macOS's question, so the answer is given by a switch for the test; with yes, the app
// writes the notification to a file instead of showing it. Ends with "notification check: ran to the end".
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopNotify } from "../packages/core/src/wall.js";

const [app, answer] = process.argv.slice(2);
const limit = setTimeout(() => { console.log("FAILED: the check didn't end within 90 seconds"); process.exit(1); }, 90000);
let failed = 0;
const ok = (m) => console.log(`ok: ${m}`), bad = (m) => { console.log(`FAILED: ${m}`); failed = 1; };
const log = join(mkdtempSync(join(tmpdir(), "notify-")), "shown.txt");
const env = { ...process.env, ...(answer ? { CLI_BATON_TEST_NOTIFICATIONS: answer, CLI_BATON_TEST_NOTIFY_LOG: log } : {}) };
const shownByApp = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

const alone = spawnSync(app, ["--notify", "cli-baton relay finished", "The check's own notification.", "finished"], { env, timeout: 30000 });
console.log(`the app alone${answer ? `, macOS's answer ${answer}` : ""}: exit ${alone.status}`);
const want = answer === "yes" ? 0 : answer ? 3 : null;
if (want != null && alone.status !== want) bad(`the app's --notify ended with ${alone.status}, not ${want}`);
else if (alone.status === 0) ok("the system took the app's notification");
else if (alone.status === 3) ok("the app says its notifications aren't allowed (yet), so cli-baton shows them as before");
else bad(`the app's --notify ended with ${alone.status}`);
if (answer === "yes") {
  const l = shownByApp();
  if (l.length === 1 && l[0].endsWith("\tfinished")) ok("shown by the app, and a click opens Finished"); else bad(`the app showed: ${JSON.stringify(l)}`);
}

const ran = [];
const shown = await desktopNotify({
  title: "cli-baton: waiting for you", message: "The check's notification, through cli-baton.", page: "../settings",
  env: { ...env, CLI_BATON_APP: app },
  spawnFn: (cmd, args, o) => { ran.push(cmd); return spawn(cmd, args, o); }
});
console.log(`cli-baton ran: ${ran.join(", ")}`);
if (!shown) bad("cli-baton says it showed nothing");
if (ran[0] !== app) bad("cli-baton didn't ask its app first");
else if (alone.status === 0 && ran.length === 1) ok("shown once, by the app");
else if (alone.status === 3 && ran.length === 2) ok("the app couldn't, so it was shown as before, once");
else bad(`shown ${ran.length} ways`);
if (answer === "yes") { const l = shownByApp(); if (l.length === 2 && l[1].endsWith("\thome")) ok("a page a click may not open became Home"); else bad(`the app showed: ${JSON.stringify(l)}`); }
clearTimeout(limit);
console.log("notification check: ran to the end");
process.exit(failed);
