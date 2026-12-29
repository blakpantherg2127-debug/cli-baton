// A first-time user's afternoon with the installed Windows app (D-337), for CI on a clean runner. Stand-in
// agents (the engine's own src/testing/fake-cli.mjs) play Claude Code and Codex, in a temporary home:
//   1. the first start: which agents were found, then Continue;
//   2. Claude Code stopped at its limit in a project: the screen says so, and "Finish it" is pressed;
//   3. Codex finishes the task: the screen says it is done, and Review opens the finished work.
// It runs the installed app's own Node and cli-baton, drives the page in Edge as a person would (by the
// words on the buttons), takes a picture at each step, and fails with what a person would have been stuck on.
//
// node scripts/app-screens/first-time.mjs <installed app folder> <out folder> [--channel msedge]
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const [dir, out] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const channel = process.argv.includes("--channel") ? process.argv[process.argv.indexOf("--channel") + 1] : "msedge";
if (!dir || !out) { console.error("usage: first-time.mjs <installed app folder> <out folder>"); process.exit(2); }
mkdirSync(out, { recursive: true });
const node = join(dir, "node", process.platform === "win32" ? "node.exe" : "node");
const engine = join(dir, "engine", "packages", "core");
const cli = join(engine, "bin", "cli-baton.js"), fake = join(engine, "src", "testing", "fake-cli.mjs");

// A temporary home with nothing of anyone's, and a small project with passing tests.
const root = realpathSync(mkdtempSync(join(tmpdir(), "cli-baton-first-time-")));
const home = join(root, "home"), project = join(root, "shop");
for (const d of [home, project, join(root, "fake")]) mkdirSync(d, { recursive: true });
const env = {
  ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "local"), APPDATA: join(home, "roaming"), XDG_STATE_HOME: join(home, "state"),
  CLI_BATON_STATE_DIR: join(home, "cli-baton"), CLI_BATON_CONFIG_DIR: join(home, "cli-baton-config"), CLI_BATON_NO_APP_COPIES: "1", CLI_BATON_NO_TIP: "1",
  CLAUDE_BIN: fake, CODEX_BIN: fake, FAKE_CLI_STATE: join(root, "fake"), FAKE_CLI_SCENARIO: join(root, "scenario.json"), NO_COLOR: "1"
};
for (const k of ["AGY_BIN", "GEMINI_CLI_BIN", "OPENCODE_BIN", "PI_BIN", "FAKE_CLI_KIND"]) delete env[k];
// Claude Code is at its limit. Codex's turn adds a line to the project, and when the relay asks it to
// check the work, it answers that the one requirement is met, quoting that line, as a real agent would.
const verdict = { requirements: [{ id: "R1", met: true, evidence: [{ file: "notes.txt", line: 1, quote: "fake step" }] }], approve: true, issues: [] };
writeFileSync(env.FAKE_CLI_SCENARIO, JSON.stringify({ claude: { default: "quota" }, codex: { default: { mode: "ok", append: "notes.txt", text: JSON.stringify(verdict) } } }));
const git = (...a) => { const r = spawnSync("git", a, { cwd: project, env, encoding: "utf8" }); if (r.status) throw new Error(`git ${a.join(" ")}: ${r.stderr}`); };
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { test: "node test.js" } }, null, 2));
writeFileSync(join(project, "test.js"), "console.log('ok 1 - checkout shows a date'); console.log('# pass 1'); console.log('# fail 0');\n");
git("init", "-q"); git("add", "-A"); git("-c", "user.name=shop", "-c", "user.email=shop@example.invalid", "commit", "-qm", "start");
// A Claude Code session in it that stopped at its five-hour limit a minute ago.
const top = spawnSync(node, ["-e", "process.stdout.write(process.cwd())"], { cwd: project, encoding: "utf8" }).stdout || project;
const logDir = join(home, ".claude", "projects", top.replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(logDir, { recursive: true });
const t = Date.now() - 60000, iso = (x) => new Date(x).toISOString(), sid = "f1r57000-0000-4000-8000-000000000000";
writeFileSync(join(logDir, `${sid}.jsonl`), [
  { type: "user", sessionId: sid, cwd: top, timestamp: iso(t - 600000), message: { role: "user", content: "Show the delivery date at checkout." } },
  { type: "assistant", sessionId: sid, cwd: top, timestamp: iso(t), error: "rate_limit", quotaLimits: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.round((t + 3 * 3600000) / 1000) }, message: { role: "assistant", content: [{ type: "text", text: "Claude usage limit reached" }] } }
].map((r) => JSON.stringify(r)).join("\n") + "\n");

// The installed app's dashboard, as the window starts it.
const dash = spawn(node, [cli, "dashboard", "--port", "0"], { cwd: home, env: { ...env, CLI_BATON_FROM_APP: "1" }, windowsHide: true });
let said = "";
dash.stderr.on("data", (d) => (said += d));
const url = await new Promise((ok, no) => {
  let buf = "";
  const timer = setTimeout(() => no(new Error(`the dashboard didn't start: ${buf}${said}`)), 60000);
  dash.stdout.on("data", (d) => { buf += d; const m = buf.match(/(http:\/\/127\.0\.0\.1:\d+)\/#token=([\w-]+)/); if (m) { clearTimeout(timer); ok(`${m[1]}/app#token=${m[2]}`); } });
});

const browser = await chromium.launch({ channel });
const page = await (await browser.newContext({ viewport: { width: 1120, height: 720 }, colorScheme: "dark" })).newPage();
const stuck = [], shots = [];
const shot = async (name) => { const f = join(out, `${name}.png`); await page.screenshot({ path: f }); shots.push(f); };
const say = () => page.locator("#say").innerText();
/** A step a person would take: fails with what they'd have been stuck on. */
async function step(name, fn) {
  try { await fn(); console.log(`✓ ${name}`); } catch (e) {
    stuck.push(`${name}: ${e.message.split("\n")[0]}`);
    console.log(`✗ ${name}: ${e.message.split("\n")[0]}`);
    await shot(`stuck--${name.replace(/\W+/g, "-")}`);
    // What the screen showed then, and what the first start was told, for whoever reads the log.
    const seen = await page.evaluate(async () => {
      const token = sessionStorage.getItem("cli-baton-token") ?? location.hash.replace(/^#token=/, "");
      let setup = null;
      try { setup = await (await fetch("/setup.json", { headers: { authorization: `Bearer ${token}` } })).text(); } catch (x) { setup = String(x); }
      return { mood: document.getElementById("app").dataset.mood, words: document.body.innerText.slice(0, 600), setup: setup?.slice(0, 600) };
    }).catch((x) => ({ error: String(x) }));
    console.log(JSON.stringify(seen, null, 1));
    throw e;
  }
}
try {
  await page.goto(url);
  await step("the first start says which agents were found", async () => {
    const sheet = page.locator("#sheet");
    await sheet.waitFor({ state: "visible", timeout: 90000 });
    await page.getByText("Welcome to cli-baton").waitFor({ timeout: 10000 });
    for (const name of ["Claude Code", "Codex"]) if (!(await sheet.innerText()).includes(name)) throw new Error(`${name} isn't listed`);
    await shot("1-first-start");
  });
  await step("Continue leaves the first start", async () => {
    await page.locator("#sheet").getByRole("button", { name: /^(Done|Continue anyway)$/ }).click();
    await page.locator("#sheet").waitFor({ state: "hidden", timeout: 10000 });
  });
  await step("the screen says Claude Code stopped and another agent can finish", async () => {
    await page.waitForFunction(() => /stopped at its limit/.test(document.getElementById("say").textContent), null, { timeout: 90000 });
    const s = await say();
    if (!/Another agent can finish it/.test(s)) throw new Error(`it says "${s}"`);
    await shot("2-stopped-at-limit");
  });
  await step("Finish it starts the work", async () => {
    await page.locator("#cards").getByRole("button", { name: "Finish it" }).click();
    await page.waitForFunction(() => !/stopped at its limit/.test(document.getElementById("say").textContent), null, { timeout: 60000 });
    await shot("3-finishing");
  });
  await step("the screen says the task is done", async () => {
    await page.waitForFunction(() => /is done/.test(document.getElementById("say").textContent), null, { timeout: 300000 });
    await shot("4-done");
  });
  await step("Review shows the finished work and what was checked", async () => {
    await page.locator("#cards").getByRole("button", { name: "Review" }).click();
    const sheet = page.locator("#sheet");
    await page.locator("#sheet-h", { hasText: "Finished" }).waitFor({ state: "visible", timeout: 10000 });
    // The sheet slides up: the picture waits until it has stopped moving.
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), null, { timeout: 5000 });
    if (!/delivery date/i.test(await sheet.innerText())) throw new Error("the finished task isn't in the list");
    const box = await sheet.boundingBox();
    if (!box || box.y < 0 || box.y + box.height > 720) throw new Error("the finished work isn't whole on the screen");
    await shot("5-review");
    if (readFileSync(join(out, "5-review.png")).equals(readFileSync(join(out, "4-done.png")))) throw new Error("Review changed nothing on the screen");
  });
} catch {
  // Already said by step().
} finally {
  console.log(`${shots.length} pictures in ${out}`);
  await browser.close();
  dash.kill();
}
if (stuck.length) {
  console.error(`A first-time user would have been stuck:\n${stuck.join("\n")}\n--- the dashboard said:\n${said.slice(-2000)}`);
  process.exit(1);
}
