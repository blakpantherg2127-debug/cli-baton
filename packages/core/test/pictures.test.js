// Better pictures (D-321): before, after and phone-size pictures of the page the work changed, with a browser
// that is already installed (a stand-in here), the project's page served on 127.0.0.1 only or its dev script
// run and stopped again; Telegram and Discord get them, ntfy never. No real browser is run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { findBrowser, staticPage, devScript, serveStatic, phoneFrame, keptPictures, shoot, takePictures, startDev, checkTail, SIZES } from "../src/pictures.js";
import { sendNotification } from "../src/notify.js";
import { pidAlive } from "../src/process.js";
import { createRedactor } from "../src/redact.js";

const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

/** A stand-in browser: writes a PNG where --screenshot says, and notes its arguments and what the page served. */
function standInBrowser() {
  const dir = tmp("pic-browser-"), log = join(dir, "calls.jsonl"), bin = join(dir, "browser.mjs");
  writeFileSync(bin, `import { writeFileSync, appendFileSync, existsSync } from "node:fs";
const a = process.argv.slice(2), url = a.at(-1), shot = a.find((x) => x.startsWith("--screenshot=")).slice(13), profile = a.find((x) => x.startsWith("--user-data-dir=")).slice(16);
const res = await fetch(url).catch(() => null), body = res ? await res.text() : "";
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: a, url, status: res?.status ?? null, body: body.slice(0, 80), profile: existsSync(profile) }) + "\\n");
if (res?.ok) writeFileSync(shot, Buffer.concat([Buffer.from(${JSON.stringify(PNG.toString("hex"))}, "hex"), Buffer.from(body)]));
`);
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []) };
}

test("an installed Chrome, Edge or Chromium is found where it is installed; nothing else, and nothing installed", () => {
  const has = (...files) => (f) => files.includes(f);
  assert.equal(findBrowser({ PATH: "/usr/bin:/opt/x" }, "linux", has(join("/opt/x", "chromium"))), join("/opt/x", "chromium"));
  assert.equal(findBrowser({ PATH: "/usr/bin" }, "linux", has()), null);
  assert.equal(findBrowser({}, "darwin", has("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge")), "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
  assert.equal(findBrowser({ PROGRAMFILES: "C:\\Program Files" }, "win32", has(join("C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"))), join("C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"));
  assert.equal(findBrowser({ CLI_BATON_BROWSER: "/my/chrome" }, "linux", has("/my/chrome", "/usr/bin/chromium")), "/my/chrome", "yours first");
});

test("which page: a changed page in the folder that serves pages, else its first page; a dev script only when it serves the web", () => {
  const dir = tmp("pic-page-");
  mkdirSync(join(dir, "public"));
  writeFileSync(join(dir, "public", "index.html"), "<h1>home</h1>");
  writeFileSync(join(dir, "public", "about.html"), "<h1>about</h1>");
  assert.deepEqual(staticPage(dir, ["src/x.js"]), { root: join(dir, "public"), path: "/" });
  assert.deepEqual(staticPage(dir, ["public/about.html"]), { root: join(dir, "public"), path: "/about.html" });
  assert.equal(staticPage(tmp("pic-none-")), null);
  const app = tmp("pic-dev-");
  writeFileSync(join(app, "package.json"), JSON.stringify({ scripts: { dev: "vite", test: "vitest" } }));
  assert.equal(devScript(app), "dev");
  writeFileSync(join(app, "package.json"), JSON.stringify({ scripts: { start: "node worker.js" } }));
  assert.equal(devScript(app), null, "a script that serves no page");
});

test("the page is served on 127.0.0.1 only, files inside its folder only", async () => {
  const dir = tmp("pic-serve-");
  writeFileSync(join(dir, "index.html"), "<h1>hi</h1>");
  writeFileSync(join(tmpdir(), "pic-secret.txt"), "secret");
  const s = await serveStatic(dir);
  try {
    assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(await (await fetch(`${s.url}/`)).text(), "<h1>hi</h1>");
    assert.notEqual((await fetch(`${s.url}/..%2fpic-secret.txt`)).status, 200);
    assert.equal((await fetch(`${s.url}/missing.html`)).status, 404);
    writeFileSync(join(dir, ".env"), "KEY=1");
    for (const p of [".env", "%2eenv", "x/../.env", ".git/config"]) assert.equal((await fetch(`${s.url}/${p}`)).status, 403, p);
  } finally { await s.close(); }
});

test("before, after and phone size: the changed page, a throwaway profile, and the before picture from the first commit", async () => {
  const repo = tmp("pic-repo-");
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.name", "T"); git(repo, "config", "user.email", "t@example.invalid");
  writeFileSync(join(repo, "index.html"), "<h1>home</h1>");
  writeFileSync(join(repo, "about.html"), "<h1>old about</h1>");
  git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "init");
  const base = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "about.html"), "<h1>new about</h1>");
  git(repo, "commit", "-qam", "change");
  const b = standInBrowser();
  const r = await takePictures({ work: repo, repo, base, changed: ["about.html"], browser: b.bin });
  assert.deepEqual(r.pictures.map((p) => p.name), ["before", "after", "phone"]);
  const calls = b.calls();
  assert.deepEqual(calls.slice(0, 2).map((c) => c.body), ["<h1>old about</h1>", "<h1>new about</h1>"]);
  assert.match(calls[2].body, /^<!doctype html>/, "phone: the page in a frame of phone width");
  assert.ok(calls.every((c) => c.args.includes("--headless=new") && c.profile), "headless, in a profile of its own");
  assert.ok(calls[2].args.includes(`--window-size=${SIZES.phone.join(",")}`));
  for (const c of calls) assert.equal(existsSync(c.args.find((x) => x.startsWith("--user-data-dir=")).slice(16)), false, "the profile is deleted");
  assert.equal(git(repo, "worktree", "list").split("\n").length, 1, "the before copy is gone");
});

test("phone size is a frame of 390 pixels, since a browser window is never narrower than 500; a page that refuses a frame gets none", async () => {
  const { createServer } = await import("node:http");
  let headers = {};
  const page = createServer((_, r) => { r.writeHead(200, { "content-type": "text/html", ...headers }); r.end("<h1>x</h1>"); });
  await new Promise((ok) => page.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${page.address().port}/a.html?x=1&y="2"`;
  try {
    const f = await phoneFrame(url);
    const html = await (await fetch(f.url)).text();
    await f.close();
    assert.match(html, /width:390px;height:844px/);
    assert.match(html, /<iframe src="http:\/\/127\.0\.0\.1:\d+\/a\.html\?x=1&amp;y=&quot;2&quot;">/);
    for (headers of [{ "x-frame-options": "DENY" }, { "content-security-policy": "default-src 'self'; frame-ancestors 'none'" }]) assert.equal(await phoneFrame(url), null);
  } finally { page.closeAllConnections(); await new Promise((r) => page.close(r)); }
  assert.equal(await phoneFrame(url), null, "nothing answers");
  const dir = tmp("pic-kept-");
  writeFileSync(join(dir, "phone.png"), PNG);
  assert.deepEqual(keptPictures(dir).map((p) => p.name), ["phone"]);
  assert.deepEqual(keptPictures(join(dir, "none")), []);
});

test("no page: no pictures, and the last lines of the final check, redacted; no browser: said why", async () => {
  const dir = tmp("pic-cli-");
  writeFileSync(join(dir, "main.py"), "print(1)\n");
  const b = standInBrowser();
  const r = await takePictures({ work: dir, browser: b.bin });
  assert.equal(r.noPage, true);
  assert.equal(r.pictures.length, 0);
  const redact = createRedactor({ env: { MY_API_KEY: "sk-live-0123456789abcdef" } });
  const t = checkTail("ok 1 - a\nok 2 - b\nusing key sk-live-0123456789abcdef\n# pass 2\n# fail 0\n", redact);
  assert.match(t, /# pass 2/);
  assert.doesNotMatch(t, /sk-live-0123456789abcdef/);
  const none = await takePictures({ work: dir, browser: null });
  assert.match(none.why, /no Chrome, Edge or Chromium/);
  assert.equal((await takePictures({ work: join(dir, "gone") })).pictures.length, 0, "never throws");
});

test("the dev script runs on this computer and exactly that process is stopped", { timeout: 60000 }, async () => {
  const app = tmp("pic-devrun-");
  writeFileSync(join(app, "srv.mjs"), `import { createServer } from "node:http";\nconst s = createServer((q, r) => r.end("<h1>app</h1>"));\ns.listen(Number(process.env.PORT), process.env.HOST, () => console.log("  Local: http://localhost:" + process.env.PORT + "/"));\nconsole.log("pid " + process.pid);\n`);
  writeFileSync(join(app, "package.json"), JSON.stringify({ scripts: { dev: "node srv.mjs" } }));
  const d = await startDev(app, "dev");
  assert.ok(d.url, d.why);
  assert.match(d.url, /^http:\/\/localhost:\d+$/, "as it says: it may listen on ::1 only");
  assert.equal(await (await fetch(`${d.url}/`)).text(), "<h1>app</h1>");
  await d.stop();
  await new Promise((r) => setTimeout(r, 500));
  assert.notEqual((await fetch(`${d.url}/`).catch(() => null))?.status, 200, "stopped");
});

test("Telegram gets the pictures as one album and then the text; Discord as files; ntfy never, nor the check's lines", async () => {
  const sent = [];
  const fakeFetch = async (url, o) => { sent.push({ url: String(url), body: o.body }); return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; };
  const saved = { telegram: { token: "123:abc", chat: "42" }, discord: "https://discord.com/api/webhooks/1/x", ntfy: "https://ntfy.sh/topic-x" };
  const pictures = [{ name: "before", png: PNG }, { name: "after", png: PNG }, { name: "phone", png: PNG }];
  const rs = await sendNotification({ project: "shop", status: "done", summary: "Done." }, { env: { CLI_BATON_TELEGRAM_API: "https://tg.example" }, saved, fetch: fakeFetch, pictures, privateNote: "The final check's last lines:\n# pass 3", retryMs: [] });
  assert.ok(rs.every((r) => r.ok), JSON.stringify(rs));
  const tg = sent.filter((s) => s.url.startsWith("https://tg.example"));
  assert.match(tg[0].url, /sendMediaGroup$/);
  assert.equal(JSON.parse(tg[0].body.get("media")).length, 3);
  assert.match(tg[1].url, /sendMessage$/);
  assert.match(JSON.parse(tg[1].body).text, /# pass 3/);
  const dc = sent.find((s) => s.url.startsWith("https://discord.com"));
  assert.ok(dc.body instanceof FormData);
  assert.ok(dc.body.get("files[2]"));
  assert.match(JSON.parse(dc.body.get("payload_json")).content, /# pass 3/);
  const nt = sent.find((s) => s.url.startsWith("https://ntfy.sh"));
  assert.equal(typeof nt.body, "string", "text only");
  assert.doesNotMatch(nt.body, /pass 3/);
  void pidAlive;
});

test("a page its dev script builds isn't served as it is; the dev script never runs in the user's own checkout", async () => {
  const app = tmp("pic-vite-");
  writeFileSync(join(app, "index.html"), '<div id="root"></div><script type="module" src="/src/main.tsx"></script>');
  writeFileSync(join(app, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
  const b = standInBrowser();
  assert.match((await takePictures({ work: app, browser: b.bin })).why, /packages aren't installed/, "not a blank picture");
  mkdirSync(join(app, "node_modules"));
  assert.match((await takePictures({ work: app, browser: b.bin, own: false })).why, /own checkout/);
  assert.equal(b.calls().length, 0);
  writeFileSync(join(app, "package.json"), JSON.stringify({ scripts: { start: "http-server ." } }));
  assert.deepEqual((await takePictures({ work: app, browser: b.bin, own: false })).pictures.map((p) => p.name), ["after", "phone"], "a plain page is served by cli-baton itself");
});

test("a new page has no before picture, and the same picture isn't sent twice", async () => {
  const dir = tmp("pic-new-");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "index.html"), "<h1>home</h1>"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  const base = git(dir, "rev-parse", "HEAD");
  // A picture that differs with the page, as a real one does.
  const run = async ({ args }) => { const html = await (await fetch(args.at(-1))).text(); writeFileSync(args.find((x) => x.startsWith("--screenshot=")).slice(13), Buffer.concat([PNG, Buffer.from(html)])); return { code: 0 }; };
  const names = async (changed) => (await takePictures({ work: dir, repo: dir, base, changed, browser: "x", run })).pictures.map((p) => p.name);
  assert.deepEqual(await names(["lib.js"]), ["after", "phone"], "nothing on the page changed");
  writeFileSync(join(dir, "about.html"), "<h1>about</h1>");
  assert.deepEqual(await names(["about.html"]), ["after", "phone"], "no other page as its before");
  writeFileSync(join(dir, "index.html"), "<h1>new home</h1>");
  assert.deepEqual(await names(["index.html"]), ["before", "after", "phone"]);
});

test("a relay takes its pictures while its worktree is there, before the done message; one that fails changes nothing", async () => {
  const { createGateway } = await import("../src/index.js"), { relay } = await import("../src/relay.js");
  for (const fails of [false, true]) {
    const dir = tmp("pic-relay-"), order = [], info = [];
    git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
    writeFileSync(join(dir, "index.html"), "<h1>old</h1>");
    writeFileSync(join(dir, "check.js"), "if (!require('fs').readFileSync('index.html','utf8').includes('new')) process.exit(1);\nconsole.log('# pass 1\\n# fail 0');\n");
    git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
    const base = git(dir, "rev-parse", "HEAD");
    const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }), async invoke(req) { writeFileSync(join(req.cwd, "index.html"), "<h1>new</h1>"); return { text: "ok" }; } };
    const gw = await createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
    let work = null, seen = null;
    try {
      const r = await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: (s) => info.push(s), cwd: dir, goal: "Say new.", verify: "node check.js", on: ["aa"], worktree: true, sleep: async () => assert.fail("no wait"),
        takePictures: async (p) => {
          work = p.work; order.push("pictures");
          seen = { page: readFileSync(join(p.work, "index.html"), "utf8"), own: p.own, base: p.base };
          writeFileSync(join(p.work, "written-by-a-dev-server.txt"), "x");
          if (fails) throw new Error("no browser today");
        },
        notifyPhone: async () => { order.push("message"); return []; } });
      assert.equal(r.status, "done");
      assert.deepEqual(order, ["pictures", "message"]);
      assert.deepEqual(seen, { page: "<h1>new</h1>", own: true, base });
      assert.equal(existsSync(work), false, "the worktree still goes, whatever a dev server wrote there");
      assert.equal(info.some((s) => s.includes("no picture of the result: no browser today")), fails);
    } finally { await gw.close(); }
  }
});
