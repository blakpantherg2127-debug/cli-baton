// Better pictures in the done message (D-321): up to three, of the page the work changed: before, after, and
// after at phone size. Off by default (the `screenshot` setting; `notify setup` offers it), since a picture
// shows whatever is on that page.
//
// cli-baton installs nothing. It uses a Chrome, Edge or Chromium that is already installed, headless, with a
// throwaway profile it deletes afterwards. It serves the project's own static page itself (127.0.0.1 only), or
// runs the project's dev script on this computer with HOST=127.0.0.1, and stops exactly the process it started.
// Without such a browser, a project that has Playwright still gets its one picture (D-272). A project with no
// web page gets the last lines of its final check instead, redacted. A missing picture never fails a relay.
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, posix, relative, resolve, sep, win32 } from "node:path";
import { spawn } from "node:child_process";

export const SIZES = { desktop: [1280, 800], phone: [390, 844] };
const STATIC_ROOTS = [".", "public", "dist", "build", "site", "www", "docs"];
const WEB_DEV = /\b(?:vite|next|nuxt|astro|svelte-kit|remix|react-scripts|webpack(?:-dev-server| serve)|parcel|http-server|serve|live-server|eleventy|gatsby|ng serve|vue-cli-service)\b/;
// Those of them that build the page: its index.html as it is in the folder shows nothing.
const WEB_BUILD = /\b(?:vite|next|nuxt|astro|svelte-kit|remix|react-scripts|webpack|parcel|eleventy|gatsby|ng serve|vue-cli-service)\b/;
const TYPES = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2" };

/** An installed Chrome, Edge or Chromium (CLI_BATON_BROWSER first), or null. Nothing is installed. */
export function findBrowser(env = process.env, platform = process.platform, exists = existsSync) {
  if (env.CLI_BATON_BROWSER) return exists(env.CLI_BATON_BROWSER) ? env.CLI_BATON_BROWSER : null;
  const join = platform === "win32" ? win32.join : posix.join; // the paths of the system asked about, wherever this runs
  const fixed = platform === "win32"
    ? [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean).flatMap((d) => [join(d, "Google", "Chrome", "Application", "chrome.exe"), join(d, "Microsoft", "Edge", "Application", "msedge.exe"), join(d, "Chromium", "Application", "chrome.exe")])
    : platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
      : [];
  const names = platform === "win32" ? [] : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable"];
  const dirs = String(env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean);
  for (const f of fixed) if (exists(f)) return f;
  for (const n of names) for (const d of dirs) { const f = join(d, n); if (exists(f)) return f; }
  return null;
}

/** The page to show: a changed .html file under a folder that serves pages, or that folder's index.html. */
export function staticPage(dir, changed = []) {
  for (const r of STATIC_ROOTS) {
    const root = resolve(dir, r);
    if (!existsSync(join(root, "index.html"))) continue;
    const page = changed.map((f) => resolve(dir, f)).find((f) => /\.html?$/i.test(f) && f.startsWith(root + sep) && existsSync(f));
    return { root, path: page ? `/${relative(root, page).split(sep).join("/")}` : "/" };
  }
  return null;
}

/** The project's dev script when it starts a web server ("dev", else "start"), or null. */
export function devScript(dir) {
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")); } catch { return null; }
  for (const name of ["dev", "start"]) { const s = pkg?.scripts?.[name]; if (typeof s === "string" && WEB_DEV.test(s)) return name; }
  return null;
}

/** Whether the project's pages are built by its dev script, so its files can't be served as they are. */
export function builtPage(dir) {
  const name = devScript(dir);
  return name != null && WEB_BUILD.test(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts[name]);
}

/** Serves `root` on 127.0.0.1 at a free port, files inside it only. Returns { url, close }. */
export function serveStatic(root) {
  const base = resolve(root);
  const server = createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch { res.writeHead(400).end(); return; }
    if (/(?:^|[\\/])\./.test(p)) { res.writeHead(403).end(); return; } // .env, .git: no part of a page
    let f = resolve(base, `.${p}`);
    if (f !== base && !f.startsWith(base + sep)) { res.writeHead(403).end(); return; }
    try { if (statSync(f).isDirectory()) f = join(f, "index.html"); } catch { /* not there */ }
    if (!existsSync(f)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": TYPES[extname(f).toLowerCase()] ?? "application/octet-stream" });
    createReadStream(f).pipe(res);
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) }));
  });
}

/**
 * A page that shows `url` in a frame of exactly `size`, for a picture at phone size. A browser window can't be
 * narrower than 500 pixels, so a 390 pixel picture taken directly is a 500 pixel page with its right side cut
 * off (seen for real in Chrome and Edge), and none of the page's own phone styles apply. Returns
 * { url, close }, or null when the page doesn't let itself be framed: no picture rather than a wrong one.
 */
export async function phoneFrame(url, size = SIZES.phone) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) }).catch(() => null);
  if (!res) return null;
  await res.body?.cancel().catch(() => {});
  if (res.headers.get("x-frame-options") || /frame-ancestors/i.test(res.headers.get("content-security-policy") ?? "")) return null;
  const html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#fff;overflow:hidden}iframe{display:block;border:0;width:${size[0]}px;height:${size[1]}px}</style><iframe src="${url.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
  const server = createServer((_, r) => { r.writeHead(200, { "content-type": "text/html; charset=utf-8" }); r.end(html); });
  await new Promise((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", ok); });
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) };
}

/** The work's page as it is now, at desktop and at phone size: [{ name, png }]. */
async function afterPictures(browser, url, run) {
  const out = [], png = await shoot(browser, url, { run });
  if (png) out.push({ name: "after", png });
  const frame = await phoneFrame(url).catch(() => null);
  if (frame) try { const small = await shoot(browser, frame.url, { size: SIZES.phone, run }); if (small) out.push({ name: "phone", png: small }); } finally { await frame.close(); }
  return out;
}

const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });

/**
 * Runs the project's dev script with HOST=127.0.0.1 and a free PORT, until it prints a local address. Returns
 * { url, stop } or { why }. `stop` ends exactly that process and its children.
 */
export async function startDev(dir, script, { env = process.env, timeoutMs = 90000 } = {}) {
  const { killTree, envIn } = await import("./process.js");
  const port = await freePort(), npm = process.platform === "win32" ? "npm.cmd" : "npm";
  let child;
  try { child = spawn(npm, ["run", script], { cwd: dir, env: { ...envIn(dir, env), HOST: "127.0.0.1", PORT: String(port), BROWSER: "none", CI: "1" }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true, shell: process.platform === "win32" }); } catch (e) { return { why: `the dev script couldn't start (${e.message})` }; }
  const stop = async () => { try { await killTree(child); } catch { /* already gone */ } };
  return await new Promise((ok) => {
    let text = "", done = false;
    const end = (r) => { if (done) return; done = true; clearTimeout(timer); ok(r); };
    const timer = setTimeout(() => { stop(); end({ why: "the dev script printed no local address in time" }); }, timeoutMs);
    const look = (c) => {
      text = (text + c).slice(-20000);
      // "localhost" stays as it is: a server that listens there may answer on ::1 only.
      const m = /(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):(\d{2,5})/.exec(text.replace(/\u001b\[[0-9;]*m/g, ""));
      if (m) end({ url: `${m[1]}://${m[2] === "0.0.0.0" ? "127.0.0.1" : m[2]}:${m[3]}`, stop });
    };
    child.stdout.on("data", look); child.stderr.on("data", look);
    child.on("error", (e) => end({ why: `the dev script couldn't start (${e.message})` }));
    child.on("exit", () => end({ why: "the dev script ended before it served a page" }));
  });
}

/** One picture with the browser, headless, in a throwaway profile. Returns a PNG Buffer or null. */
export async function shoot(browser, url, { size = SIZES.desktop, run, timeoutMs = 45000 } = {}) {
  const runProcess = run ?? (await import("./process.js")).runProcess;
  const profile = mkdtempSync(join(tmpdir(), "cli-baton-browser-")), out = join(profile, "shot.png");
  try {
    await runProcess({ bin: browser, args: ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--hide-scrollbars", `--user-data-dir=${profile}`, `--window-size=${size[0]},${size[1]}`, "--virtual-time-budget=5000", `--screenshot=${out}`, url], timeoutMs }).catch(() => null);
    if (!existsSync(out)) return null;
    const png = readFileSync(out);
    return png.length > 8 && png.subarray(1, 4).toString() === "PNG" ? png : null;
  } finally { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
}

/**
 * The pictures for a finished relay: { pictures: [{ name, png }], why? }. `work`: its folder; `base`: the commit it
 * started from (for "before", only of a static page, which needs no install); `changed`: the files it changed;
 * `own`: whether the folder is the relay's own worktree. The dev script runs only there: in the user's checkout
 * it could write files, or get in the way of the dev server they have running.
 */
export async function takePictures({ work, repo = work, base = null, changed = [], own = true, env = process.env, run, browser = findBrowser(env), git } = {}) {
  if (!work || !existsSync(work)) return { pictures: [], why: "the work's folder is gone" };
  if (!browser) {
    const { playwrightIn, screenshotOf } = await import("./screenshot.js");
    if (playwrightIn(work)) { const s = await screenshotOf(work, { run, env }); return s.png ? { pictures: [{ name: "after", png: s.png }] } : { pictures: [], why: s.why }; }
    return { pictures: [], why: "no Chrome, Edge or Chromium is installed (cli-baton installs none)" };
  }
  const page = builtPage(work) ? null : staticPage(work, changed);
  const pictures = [];
  if (page) {
    if (base) {
      const before = await beforeTree(repo, base, git);
      if (before) {
        try { const old = staticPage(before.dir, changed); if (old && (page.path === "/" || existsSync(join(old.root, page.path)))) { const s = await serveStatic(old.root); try { const png = await shoot(browser, s.url + page.path, { run }); if (png) pictures.push({ name: "before", png }); } finally { await s.close(); } } }
        finally { await before.remove(); }
      }
    }
    const s = await serveStatic(page.root);
    try { pictures.push(...await afterPictures(browser, s.url + page.path, run)); } finally { await s.close(); }
    // The same picture twice says nothing.
    if (pictures[0]?.name === "before" && pictures[1]?.name === "after" && pictures[0].png.equals(pictures[1].png)) pictures.shift();
    return pictures.length ? { pictures } : { pictures, why: "the browser saved no picture" };
  }
  const script = devScript(work);
  if (!script) return { pictures: [], why: "no web page in this project", noPage: true };
  if (!own) return { pictures: [], why: "its dev script isn't run in your own checkout" };
  if (!existsSync(join(work, "node_modules"))) return { pictures: [], why: "its packages aren't installed in the work's folder, so its dev script can't run" };
  const dev = await startDev(work, script, { env });
  if (!dev.url) return { pictures: [], why: dev.why };
  try { pictures.push(...await afterPictures(browser, `${dev.url}/`, run)); } finally { await dev.stop(); }
  return pictures.length ? { pictures } : { pictures, why: "the browser saved no picture" };
}

/** The pictures kept for a relay, as takePictures gave them. */
export function keptPictures(dir) {
  return ["before", "after", "phone"].map((name) => ({ name, file: join(dir, `${name}.png`) })).filter((p) => existsSync(p.file)).map((p) => ({ name: p.name, png: readFileSync(p.file) }));
}

/** The work as it was at `base`, in a temporary worktree, or null. */
async function beforeTree(repo, base, git) {
  const run = git ?? (async (cwd, args) => { const { runProcess } = await import("./process.js"); const r = await runProcess({ bin: "git", args, cwd, timeoutMs: 60000 }).catch(() => ({ code: 1 })); return r.code === 0; });
  const dir = mkdtempSync(join(tmpdir(), "cli-baton-before-"));
  rmSync(dir, { recursive: true, force: true });
  if (!(await run(repo, ["worktree", "add", "--detach", dir, base]))) return null;
  return { dir, remove: async () => { await run(repo, ["worktree", "remove", "--force", dir]); rmSync(dir, { recursive: true, force: true }); } };
}

/** For a project with no web page: the last lines of the final check, redacted, as a short block of text. */
export function checkTail(tail, redact = (s) => s, lines = 12) {
  const t = String(tail ?? "").split(/\r?\n/).filter((l) => l.trim()).slice(-lines).join("\n");
  return t ? redact(t).slice(-1500) : null;
}
