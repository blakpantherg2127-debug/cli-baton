// For CI on a Mac or Windows: cli-baton's own notification goes through its app, and is shown exactly once (D-396).
// The app, asked alone, says whether the system took it (0) or doesn't allow its notifications (3). Then cli-baton
// itself, told where the app is: through the app, and shown again the old way only when the app couldn't.
// node scripts/notify-check.mjs <the app's program>
import { spawn, spawnSync } from "node:child_process";
import { desktopNotify } from "../packages/core/src/wall.js";

const app = process.argv[2];
let failed = 0;
const ok = (m) => console.log(`ok: ${m}`), bad = (m) => { console.log(`FAILED: ${m}`); failed = 1; };

const alone = spawnSync(app, ["--notify", "cli-baton relay finished", "The check's own notification.", "finished"], { timeout: 30000 });
console.log(`the app alone: exit ${alone.status}`);
if (alone.status === 0) ok("the system took the app's notification");
else if (alone.status === 3) console.log("::notice::this machine doesn't allow the app's notifications (nobody has answered macOS's question here), so cli-baton shows them as before");
else bad(`the app's --notify ended with ${alone.status}`);

const ran = [];
const shown = await desktopNotify({
  title: "cli-baton relay finished", message: "The check's notification, through cli-baton.", page: "finished",
  env: { ...process.env, CLI_BATON_APP: app },
  spawnFn: (cmd, args, o) => { ran.push(cmd); return spawn(cmd, args, o); }
});
console.log(`cli-baton ran: ${ran.join(", ")}`);
if (!shown) bad("cli-baton says it showed nothing");
if (ran[0] !== app) bad("cli-baton didn't ask its app first");
else if (alone.status === 0 && ran.length === 1) ok("shown once, by the app");
else if (alone.status === 3 && ran.length === 2) ok("the app couldn't, so it was shown as before, once");
else if (alone.status === 0 || alone.status === 3) bad(`shown ${ran.length} ways`);
process.exit(failed);
