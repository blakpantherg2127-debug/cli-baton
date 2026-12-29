// A whole evening with the installed Windows app, for CI on a clean runner. Stand-in agents (the engine's own
// src/testing/fake-cli.mjs) play Claude Code and Codex, in a temporary home, with takeover on:
//   1. Claude Code stops at its limit in a project: the watcher hands the task to Codex by itself;
//   2. Codex reaches its limit too: the task waits for the earliest reset;
//   3. the reset comes, Codex finishes, and Review shows the finished work.
// At each step the window, the panel by the clock and the tray icon's mood are checked by their words, and the
// window and the panel are pictured. The icon itself is drawn by the app afterwards from moods.json.
//
// node scripts/app-screens/evening.mjs <installed app folder> <out folder> [--channel msedge]
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const [dir, out] = process.argv.slice(2).filter((a) => !a.startsWith("--") && a !== "msedge" && a !== "chromium");
const channel = process.argv.includes("--channel") ? process.argv[process.argv.indexOf("--channel") + 1] : "msedge";
if (!dir || !out) { console.error("usage: evening.mjs <installed app folder> <out folder>"); process.exit(2); }
mkdirSync(out, { recursive: true });
const node = join(dir, "node", process.platform === "win32" ? "node.exe" : "node");
const engine = join(dir, "engine", "packages", "core");
const cli = join(engine, "bin", "cli-baton.js"), fake = join(engine, "src", "testing", "fake-cli.mjs");

const root = realpathSync(mkdtempSync(join(tmpdir(), "cli-baton-evening-")));
const home = join(root, "home"), project = join(root, "shop");
for (const d of [home, project, join(root, "fake")]) mkdirSync(d, { recursive: true });
const env = {
  ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "local"), APPDATA: join(home, "roaming"), XDG_STATE_HOME: join(home, "state"),
  CLI_BATON_STATE_DIR: join(home, "cli-baton"), CLI_BATON_CONFIG_DIR: join(home, "cli-baton-config"), CLI_BATON_NO_APP_COPIES: "1", CLI_BATON_NO_TIP: "1",
  CLAUDE_BIN: fake, CODEX_BIN: fake, FAKE_CLI_STATE: join(root, "fake"), FAKE_CLI_SCENARIO: join(root, "scenario.json"), NO_COLOR: "1", CLI_BATON_FROM_APP: "1"
};
for (const k of ["AGY_BIN", "GEMINI_CLI_BIN", "OPENCODE_BIN", "PI_BIN", "FAKE_CLI_KIND"]) delete env[k];
// Claude Code stays at its limit. Codex does one turn, then reaches its own limit, which resets `resetIn` ms from
// when this is written, said as Codex says it ("try again at 4:42 PM"). After the reset it finishes, and when
// the relay asks it to check the work, it answers that the one requirement is met, quoting the line it added.
const verdict = { requirements: [{ id: "R1", met: true, evidence: [{ file: "notes.txt", line: 1, quote: "fake step" }] }], approve: true, issues: [] };
function scenario(resetIn) {
  const r = new Date(Date.now() + resetIn), h = r.getHours();
  const at = `${h % 12 || 12}:${String(r.getMinutes()).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
  writeFileSync(env.FAKE_CLI_SCENARIO, JSON.stringify({ claude: { default: "quota" }, codex: { sequence: [{ mode: "ok", append: "notes.txt" }, { mode: "quota", resetText: `You've hit your usage limit. Try again at ${at}.` }], default: { mode: "ok", append: "notes.txt", text: JSON.stringify(verdict) } } }));
}
scenario(150000);
const git = (...a) => { const r = spawnSync("git", a, { cwd: project, env, encoding: "utf8" }); if (r.status) throw new Error(`git ${a.join(" ")}: ${r.stderr}`); };
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { test: "node test.js" } }, null, 2));
writeFileSync(join(project, "test.js"), "console.log('ok 1 - checkout shows a date'); console.log('# pass 1'); console.log('# fail 0');\n");
git("init", "-q"); git("add", "-A"); git("-c", "user.name=shop", "-c", "user.email=shop@example.invalid", "commit", "-qm", "start");
const top = spawnSync(node, ["-e", "process.stdout.write(process.cwd())"], { cwd: project, encoding: "utf8" }).stdout || project;
const logDir = join(home, ".claude", "projects", top.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(logDir, { recursive: true });
// Takeover on, and the first start already seen, as on an evening after the first one.
const set = spawnSync(node, [cli, "settings", "set", "takeover", "on"], { cwd: home, env, encoding: "utf8" });
if (set.status) throw new Error(`settings set takeover on: ${set.stderr}`);

// The installed app's dashboard and watcher, as the window starts them.
const said = { dash: "", watch: "" };
const dash = spawn(node, [cli, "dashboard", "--port", "0"], { cwd: home, env, windowsHide: true });
dash.stderr.on("data", (d) => (said.dash += d));
const watchLog = join(root, "watch.log");
const watch = spawn(node, [cli, "watch", "--log", watchLog], { cwd: home, env, windowsHide: true });
watch.stderr.on("data", (d) => (said.watch += d));
const base = await new Promise((ok, no) => {
  let buf = "";
  const timer = setTimeout(() => no(new Error(`the dashboard didn't start: ${buf}${said.dash}`)), 120000);
  dash.stdout.on("data", (d) => { buf += d; const m = buf.match(/(http:\/\/127\.0\.0\.1:\d+)\/#token=([\w-]+)/); if (m) { clearTimeout(timer); ok({ url: m[1], token: m[2] }); } });
});
const watchSaid = () => { try { return readFileSync(watchLog, "utf8"); } catch { return ""; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 240 && !/Watching/.test(watchSaid()); i++) await sleep(500);
if (!/Watching/.test(watchSaid())) throw new Error(`the watcher didn't start: ${watchSaid()}${said.watch}`);
await fetch(`${base.url}/setup-done`, { method: "POST", headers: { authorization: `Bearer ${base.token}`, "content-type": "application/json" }, body: "{}" });

const browser = await chromium.launch({ channel });
const ctx = await browser.newContext({ colorScheme: "dark" });
const win = await ctx.newPage(), panel = await ctx.newPage();
await win.setViewportSize({ width: 1120, height: 720 });
await panel.setViewportSize({ width: 380, height: 460 });
await win.goto(`${base.url}/app#token=${base.token}`);
await panel.goto(`${base.url}/app?panel=1#token=${base.token}`);
const tray = async () => (await fetch(`${base.url}/tray.json`, { headers: { authorization: `Bearer ${base.token}` } })).json();
const stuck = [], moods = [], seen = [];
let since = Date.now();
const clock = () => `${((Date.now() - since) / 1000).toFixed(0)} s`;
// The window, the panel and the icon's mood, every second, as a log of what a person would have seen.
let last = "", watching = true;
(async () => {
  while (watching) {
    try {
      const t = await tray(), s = `${t.mood} | ${t.headline}`;
      if (s !== last) { last = s; seen.push({ at: Date.now() - since, mood: t.mood, headline: t.headline }); console.log(`  ${clock()}  ${s}`); }
    } catch { /* the next one */ }
    await sleep(1000);
  }
})();
const words = (p) => p.locator("#say").innerText();
async function shoot(name, mood) {
  for (const [p, tag] of [[win, "window"], [panel, "panel"]]) {
    await p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), null, { timeout: 5000 }).catch(() => {});
    await p.screenshot({ path: join(out, `${name}--${tag}.png`) });
  }
  moods.push({ step: name, mood });
}
/** One step of the evening: waits until the window, the panel and the icon all say it, or says what they said. */
async function step(name, { mood, say, within }) {
  try {
    const until = Date.now() + within;
    for (;;) {
      const t = await tray().catch(() => ({}));
      const w = await words(win).catch(() => ""), p = await words(panel).catch(() => "");
      if ([].concat(mood).includes(t.mood) && say.test(t.headline ?? "") && say.test(w) && say.test(p)) break;
      if (Date.now() > until) throw new Error(`after ${within / 1000} s the icon's mood is "${t.mood}", the window says "${w}", the panel says "${p}"`);
      await sleep(500);
    }
    await shoot(name, (await tray()).mood);
    console.log(`✓ ${name} (${clock()})`);
    return true;
  } catch (e) {
    stuck.push(`${name}: ${e.message.split("\n")[0]}`);
    console.log(`✗ ${name}: ${e.message.split("\n")[0]}`);
    await win.screenshot({ path: join(out, `stuck--${name.replace(/\W+/g, "-")}.png`) }).catch(() => {});
    return false;
  }
}
try {
  await step("1-before", { mood: "first", say: /Nothing has happened yet/, within: 120000 });
  // Claude Code stops at its five-hour limit, which resets in three hours.
  since = Date.now();
  const sid = "e7e17000-0000-4000-8000-000000000000", t = Date.now(), iso = (x) => new Date(x).toISOString();
  writeFileSync(join(logDir, `${sid}.jsonl`), [
    { type: "user", sessionId: sid, cwd: top, timestamp: iso(t - 600000), message: { role: "user", content: "Show the delivery date at checkout." } },
    { type: "assistant", sessionId: sid, cwd: top, timestamp: iso(t), error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.round((t + 3 * 3600000) / 1000) }, message: { role: "assistant", content: [{ type: "text", text: "Claude usage limit reached" }] } }
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
  for (let i = 0; i < 120 && !/started relay/.test(watchSaid()); i++) await sleep(500);
  if (!/started relay/.test(watchSaid())) throw new Error(`the watcher didn't take the task over: ${watchSaid()}`);
  const tookOver = Date.now() - since;
  console.log(`  ${clock()}  the watcher took the task over`);
  // Codex's limit resets two and a half minutes from now.
  scenario(150000);
  // Once taken over, nothing offers "Finish it" for long: the window says it is being finished, or, as Codex
  // reaches its limit within seconds here, that it carries on after the reset.
  await step("2-taken-over", { mood: ["running", "waiting"], say: /working on .Show the delivery date|carries on at/, within: 15000 });
  await step("3-every-agent-at-its-limit", { mood: "waiting", say: /Every agent is at its limit\..*carries on at/, within: 120000 });
  await step("4-done-after-the-reset", { mood: "finished", say: /is done and checked/, within: 360000 });
  try {
    await win.locator("#cards").getByRole("button", { name: "Review" }).click();
    await win.locator("#sheet-h", { hasText: "Finished" }).waitFor({ state: "visible", timeout: 10000 });
    await win.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), null, { timeout: 5000 });
    const text = await win.locator("#sheet").innerText();
    if (!/delivery date/i.test(text)) throw new Error("the finished task isn't in the list");
    await win.screenshot({ path: join(out, "5-review--window.png") });
    console.log("✓ 5-review shows the finished work");
  } catch (e) { stuck.push(`5-review: ${e.message.split("\n")[0]}`); console.log(`✗ 5-review: ${e.message.split("\n")[0]}`); }
  const stillOffered = seen.filter((s) => s.mood === "needs-you" && s.at > tookOver + 15000);
  if (stillOffered.length) stuck.push(`"Finish it" was still offered ${((stillOffered.at(-1).at - tookOver) / 1000).toFixed(0)} s after the watcher took the task over`);
} catch (e) {
  stuck.push(e.message.split("\n")[0]);
} finally {
  watching = false;
  writeFileSync(join(out, "moods.json"), JSON.stringify(moods, null, 1));
  writeFileSync(join(out, "seen.json"), JSON.stringify(seen, null, 1));
  await browser.close();
  dash.kill(); watch.kill();
}
if (stuck.length) {
  let relayLog = "";
  try { relayLog = readFileSync(join(project, ".clibaton", "relay.log"), "utf8"); } catch { /* none */ }
  console.error(`A person would have been stuck or misled:\n${stuck.join("\n")}\n--- the watcher said:\n${watchSaid().slice(-2000)}\n--- the relay said:\n${relayLog.slice(-3000)}\n--- the dashboard said:\n${said.dash.slice(-1500)}`);
  process.exit(1);
}
