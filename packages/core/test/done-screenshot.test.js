// A picture of the result in the "done" message (D-272), for a web project that already has Playwright:
// the project's own Playwright and config, a throwaway test that is removed again, Telegram only. A
// stand-in Playwright and a fake fetch: no browser, app or message is real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { playwrightIn, screenshotOf } from "../src/screenshot.js";
import { sendNotification } from "../src/notify.js";
import { setUserSetting, settingValue } from "../src/settings.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const TOKEN = ["11223", "AAH-shot-secret-part-abcdef"].join(":");

/** A git project with a Playwright config and a stand-in Playwright that saves a picture where the config says. */
function webProject({ saves = true } = {}) {
  const dir = tmp("shot-project-");
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main"); git("config", "user.name", "T"); git("config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "playwright.config.ts"), "export default { use: { baseURL: 'http://localhost:5173' }, webServer: { command: 'npm run dev', url: 'http://localhost:5173' } };\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  git("add", "-A"); git("commit", "-qm", "init");
  const cli = join(dir, "node_modules", "@playwright", "test");
  mkdirSync(cli, { recursive: true });
  // The stand-in reads the config it was given and the test beside it, and writes the picture the test asks for.
  writeFileSync(join(cli, "cli.js"), `const fs = require("fs"), path = require("path");
const cfg = process.argv[process.argv.indexOf("--config") + 1];
const spec = fs.readFileSync(path.join(path.dirname(cfg), "shot.spec.ts"), "utf8");
const conf = fs.readFileSync(cfg, "utf8");
if (!/import base from "\\.\\.\\/\\.\\.\\/playwright\\.config"/.test(conf)) { console.error("not the project's config: " + conf); process.exit(1); }
if (${saves}) fs.writeFileSync(JSON.parse(spec.match(/path: (".*?")/)[1]), Buffer.from("${PNG.toString("hex")}", "hex"));
process.exit(${saves ? 0 : 1});
`);
  return { dir, git };
}

test("only a project with a Playwright config and Playwright installed gets a picture", () => {
  assert.equal(playwrightIn(tmp("shot-none-")), null);
  const { dir } = webProject();
  assert.ok(playwrightIn(dir).config.endsWith("playwright.config.ts"));
  assert.ok(playwrightIn(dir).cli.includes(join("node_modules", "@playwright", "test")));
});

test("the screenshot comes from the project's own Playwright and config, and leaves nothing behind", async () => {
  const { dir, git } = webProject();
  const r = await screenshotOf(dir, { timeoutMs: 60000 });
  assert.ok(r.png, r.why);
  assert.equal(r.png.subarray(1, 4).toString(), "PNG");
  assert.equal(git("status", "--porcelain"), "", "nothing added to the project");
  assert.equal(existsSync(join(dir, ".clibaton")), false);
  // When Playwright can't open the app: no picture, and why.
  const bad = webProject({ saves: false });
  assert.deepEqual(await screenshotOf(bad.dir, { timeoutMs: 60000 }), { why: "Playwright couldn't open the app" });
  assert.deepEqual(readdirSync(bad.dir).sort(), [".git", ".gitignore", "node_modules", "playwright.config.ts"]);
});

test("a picture is sent only when you turned that on, and a project can't", () => {
  const env = { CLI_BATON_CONFIG_DIR: tmp("shot-config-") };
  assert.equal(settingValue("screenshot", { env }).value, false, "off until you say so: it shows your app to Telegram");
  assert.equal(settingValue("screenshot", { env, project: { screenshot: true } }).value, false);
  setUserSetting("screenshot", "on", env);
  assert.equal(settingValue("screenshot", { env }).value, true);
});

test("the picture goes to Telegram with the text as its caption; the others get the text; a failed picture falls back to text", async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ method: String(url).split("/").pop(), init }); return { ok: !String(url).endsWith("/sendPhoto") || !fetchFn.failPhoto, status: 200, json: async () => ({ ok: true }) }; };
  const saved = { telegram: { token: TOKEN, chat: "77" }, discord: "https://discord.com/api/webhooks/1/x" };
  await sendNotification({ project: "shop", status: "done", summary: "All tests pass." }, { env: {}, saved, fetch: fetchFn, telegramPhoto: PNG });
  const photo = calls.find((c) => c.method === "sendPhoto");
  assert.ok(photo.init.body instanceof FormData);
  assert.equal(photo.init.body.get("chat_id"), "77");
  assert.equal(photo.init.body.get("caption"), "cli-baton · shop: done\nAll tests pass.");
  assert.equal(Buffer.from(await photo.init.body.get("photo").arrayBuffer()).subarray(1, 4).toString(), "PNG");
  assert.equal(calls.filter((c) => c.method === "sendMessage").length, 0);
  assert.doesNotMatch(String(calls.find((c) => c.method !== "sendPhoto").init.body), /PNG|photo/);
  calls.length = 0; fetchFn.failPhoto = true;
  const r = await sendNotification({ project: "shop", status: "done", summary: "Again." }, { env: {}, saved: { telegram: saved.telegram }, fetch: fetchFn, telegramPhoto: PNG });
  assert.deepEqual(calls.map((c) => c.method), ["sendPhoto", "sendMessage"]);
  assert.equal(r[0].ok, true);
  // An upload that breaks or takes too long doesn't cost you the message either.
  const sent = [];
  const breaks = async (url, init) => { const m = String(url).split("/").pop(); sent.push(m); if (m === "sendPhoto") throw new Error("socket hang up"); assert.equal(init.signal.aborted, false); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
  const b = await sendNotification({ project: "shop", status: "done", summary: "Third." }, { env: {}, saved: { telegram: saved.telegram }, fetch: breaks, telegramPhoto: PNG });
  assert.deepEqual([sent, b[0].ok], [["sendPhoto", "sendMessage"], true]);
});
