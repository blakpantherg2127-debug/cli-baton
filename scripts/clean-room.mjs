#!/usr/bin/env node
// Follows the library quickstart in docs/GUIDE.md literally in an empty folder, the way a stranger would.
//   node scripts/clean-room.mjs <cli-baton-x.y.z.tgz> [workdir]
// The quickstart code is extracted verbatim from docs/GUIDE.md, so docs and test can't drift apart.
// The quickstart runs sealed: PATH holds only Node, HOME is an empty folder and no API keys are
// set, so no real CLI or login on this machine can answer. The only backend is a local
// OpenAI-compatible fake (OPENAI_API_KEY + OPENAI_BASE_URL + OPENAI_MODEL, as the guide documents),
// and the script checks that the fake really served the calls.
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tgz = resolve(process.argv[2] ?? "");
if (!process.argv[2] || !existsSync(tgz)) { console.error("usage: node scripts/clean-room.mjs <cli-baton-*.tgz> [workdir]"); process.exit(2); }
const app = process.argv[3] ? resolve(process.argv[3]) : mkdtempSync(join(tmpdir(), "baton-clean-"));
mkdirSync(app, { recursive: true });
const isWin = process.platform === "win32";
let failed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok || !detail ? "" : `\n${detail}`}`); if (!ok) failed++; };

// Async on purpose: the fake server below lives in this process and must keep answering.
function run(cmd, args, env) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: app, env, shell: isWin && cmd !== process.execPath, windowsHide: true });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill(), 180000);
    child.on("error", (e) => { clearTimeout(timer); done({ status: null, stdout: out, stderr: `${err}\n${e.message}` }); });
    child.on("close", (status) => { clearTimeout(timer); done({ status, stdout: out, stderr: err }); });
  });
}

// A sealed environment: nothing on PATH but Node, an empty home, no keys, no CLI overrides.
function sealedEnv(extra = {}) {
  const home = mkdtempSync(join(tmpdir(), "baton-clean-home-"));
  const env = { PATH: dirname(process.execPath), HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), TMPDIR: tmpdir(), TEMP: tmpdir(), TMP: tmpdir(), ...extra };
  for (const k of ["SystemRoot", "SYSTEMROOT", "ComSpec", "PATHEXT", "WINDIR"]) if (process.env[k]) env[k] = process.env[k];
  return env;
}

// 1. The quickstart code, verbatim from the guide.
const guide = readFileSync(join(ROOT, "docs", "GUIDE.md"), "utf8");
const block = [...guide.matchAll(/```js\r?\n([\s\S]*?)```/g)].map((m) => m[1]).find((c) => c.startsWith("// quickstart.mjs"));
check(!!block, "docs/GUIDE.md has a quickstart.mjs block");
if (!block) process.exit(1);

// 2. A local OpenAI-compatible fake that answers like a model would.
let served = 0;
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    served++;
    const msgs = JSON.parse(body || "{}").messages ?? [];
    const all = msgs.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
    const last = String(msgs.at(-1)?.content ?? "");
    const text = /prime/i.test(last) ? JSON.stringify({ primes: [2, 3, 5] })
      : /deadline again/i.test(last) ? (/March 3/.test(all) ? "The deadline is March 3." : "I don't know the deadline.")
      : "Noted.";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "x", object: "chat.completion", model: "fake", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const fake = { OPENAI_API_KEY: "sk-clean-room-fake", OPENAI_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, OPENAI_MODEL: "fake-model" };
const cliJs = join(app, "node_modules", "cli-baton", "bin", "cli-baton.js");

try {
  // 3. The guide's steps, in order. npm install uses the real environment (it needs the network);
  // everything after it runs sealed.
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "clean-room-app", private: true, type: "module" }, null, 2));
  const inst = await run(isWin ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund", tgz], process.env);
  check(inst.status === 0, "npm install cli-baton (from the packed tarball)", inst.stderr);

  // `npx cli-baton` resolves to node_modules/.bin; call the same entry point with the sealed env.
  const none = await run(process.execPath, [cliJs, "detect"], sealedEnv());
  check(/No backend found yet/.test(none.stdout) && /npm install -g @anthropic-ai\/claude-code/.test(none.stdout), "detect with nothing installed explains what to do", none.stdout + none.stderr);

  const det = await run(process.execPath, [cliJs, "detect"], sealedEnv(fake));
  check(det.status === 0 && /openai/i.test(det.stdout), "cli-baton detect finds the configured backend", det.stdout + det.stderr);

  writeFileSync(join(app, "quickstart.mjs"), block);
  const before = served;
  const q = await run(process.execPath, ["quickstart.mjs"], sealedEnv(fake));
  check(q.status === 0, "node quickstart.mjs exits 0", q.stdout + q.stderr);
  check(served - before >= 3, `the quickstart's calls went to the local fake (${served - before} requests), not to anything installed on this machine`);
  check(/\[\s*2,\s*3,\s*5\s*\]/.test(q.stdout), "structured call printed the validated primes", q.stdout);
  check(/March 3/.test(q.stdout), "the session remembered the deadline", q.stdout);
  check(existsSync(join(app, ".clibaton")), "state lives in .clibaton/ in the project, as documented");
} finally {
  server.close();
}
console.log(failed ? `\n${failed} check(s) failed in ${app}` : `\nclean-room quickstart passed (${app})`);
process.exitCode = failed ? 1 : 0;
