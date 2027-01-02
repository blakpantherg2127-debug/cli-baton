// For CI on a Mac or Windows: cli-baton's own notification goes through its app, and is shown exactly once (D-396).
// The app, asked alone, says whether the system took it (0) or doesn't allow its notifications (3). Then cli-baton
// itself, told where the app is: through the app, and shown again the old way only when the app couldn't.
//   node scripts/notify-check.mjs <the app's program> [yes | no | waiting | installed | unkept]
// On a Mac nobody can answer macOS's question, so the answer is given by a switch for the test; with yes, the app
// writes the notification to a file instead of showing it. On Windows there is no question: "turned off" (3) is a
// failure; an app that isn't installed (no Start menu shortcut with its name) may fail to show it (4), which then
// goes the old way; installed, it must show it (0); with "show in notification center" off it is handed to Windows,
// which keeps nothing (5), and it isn't shown again the old way. Ends with "notification check: ran to the end".
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { desktopNotify } from "../packages/core/src/wall.js";
import { relayTitle } from "../packages/core/src/relay-status.js";

// Every title cli-baton gives a desktop notification, read from its code, so a new one is checked too: each
// `title:` whose text starts with "cli-baton" (what is worked out while it runs reads "Claude Code"), and every
// ending of a relay.
function titles() {
  const core = fileURLToPath(new URL("../packages/core/", import.meta.url));
  const files = [...readdirSync(join(core, "src")).filter((f) => f.endsWith(".js")).map((f) => join(core, "src", f)), join(core, "bin", "cli-baton.js")];
  const out = new Set(["done", "needs-review", "changes-requested", "unverified", "failed"].map(relayTitle));
  const literal = (t, i) => {
    const q = t[i];
    if (q === '"' || q === "'") { let j = i + 1, v = ""; while (j < t.length && t[j] !== q) { if (t[j] === "\\") j++; v += t[j++]; } return { v, end: j + 1 }; }
    if (q !== "`") return null;
    let j = i + 1, v = "";
    while (j < t.length && t[j] !== "`") {
      if (t[j] === "$" && t[j + 1] === "{") {
        let depth = 1; j += 2;
        while (j < t.length && depth) { if (t[j] === "`") { j = literal(t, j).end; continue; } if (t[j] === "{") depth++; if (t[j] === "}") depth--; j++; }
        v += "Claude Code";
      } else { if (t[j] === "\\") j++; v += t[j++]; }
    }
    return { v, end: j + 1 };
  };
  for (const f of files) {
    const t = readFileSync(f, "utf8");
    for (const m of t.matchAll(/\btitle:\s*/g)) { const l = literal(t, m.index + m[0].length); if (l && /^cli-baton\b/.test(l.v) && l.v.length <= 80) out.add(l.v); }
  }
  return [...out];
}

const [app, answer] = process.argv.slice(2);
const limit = setTimeout(() => { console.log("FAILED: the check didn't end within 4 minutes"); process.exit(1); }, 240000);
let failed = 0;
const ok = (m) => console.log(`ok: ${m}`), bad = (m) => { console.log(`FAILED: ${m}`); failed = 1; };
const log = join(mkdtempSync(join(tmpdir(), "notify-")), "shown.txt");
const mac = ["yes", "no", "waiting"].includes(answer);
const env = { ...process.env, ...(mac ? { CLI_BATON_TEST_NOTIFICATIONS: answer, CLI_BATON_TEST_NOTIFY_LOG: log } : {}) };
const shownByApp = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);

const alone = spawnSync(app, ["--notify", "cli-baton relay finished", "The check's own notification.", "finished"], { env, timeout: 30000 });
console.log(`the app alone${answer ? `, macOS's answer ${answer}` : ""}: exit ${alone.status}${String(alone.stderr ?? "").trim() ? ` (${String(alone.stderr).trim()})` : ""}`);
const want = answer === "yes" || answer === "installed" ? [0] : answer === "unkept" ? [5] : mac ? [3] : [0, 4];
if (!want.includes(alone.status)) bad(`the app's --notify ended with ${alone.status}, not ${want.join(" or ")}`);
else if (alone.status === 0) ok("the system took the app's notification, and kept it");
else if (alone.status === 3) ok("the app says its notifications aren't allowed (yet), so cli-baton shows them as before");
else if (alone.status === 5) ok("handed to Windows, which kept nothing: it may have shown, so it isn't shown again");
else console.log("::notice::not installed, Windows didn't keep the app's notification, so cli-baton shows it the old way");
if (answer === "yes") {
  const l = shownByApp();
  if (l.length === 1 && l[0].endsWith("\tfinished")) ok("shown by the app, and a click opens Finished"); else bad(`the app showed: ${JSON.stringify(l)}`);
}

// Every title cli-baton really uses, through the app, as a notification: never taken for anything else.
const all = titles();
console.log(`${all.length} titles from the code, among them: ${all.filter((x) => x.startsWith("cli-baton:")).slice(0, 3).join(" | ")}`);
if (!all.some((x) => x.startsWith("cli-baton: "))) bad("no title that starts \"cli-baton: \" was found in the code");
const before = shownByApp().length;
for (const t of all) {
  const r = spawnSync(app, ["--notify", t, "m", "home"], { env, timeout: 30000 });
  if (r.status !== alone.status) bad(`"${t}": the app answered ${r.status}, not ${alone.status} as for the others`);
}
if (answer === "yes") {
  const l = shownByApp().slice(before).map((x) => x.split("\t")[0]);
  if (JSON.stringify(l) === JSON.stringify(all)) ok(`all ${all.length} titles were shown as notifications, word for word`); else bad(`the app showed ${JSON.stringify(l)}`);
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
else if ((alone.status === 0 || alone.status === 5) && ran.length === 1) ok("shown once, by the app");
else if ((alone.status === 3 || alone.status === 4) && ran.length === 2) ok("the app couldn't, so it was shown as before, once");
else bad(`shown ${ran.length} ways`);
if (answer === "yes") { const l = shownByApp(); if (l.length === all.length + 2 && l.at(-1).endsWith("\thome")) ok("a page a click may not open became Home"); else bad(`the app showed: ${JSON.stringify(l)}`); }
clearTimeout(limit);
console.log("notification check: ran to the end");
process.exit(failed);
