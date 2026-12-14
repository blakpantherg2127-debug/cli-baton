#!/usr/bin/env node
// Follows the README quickstart literally in an empty folder, the way a stranger would.
//   node scripts/clean-room.mjs <cli-baton-x.y.z.tgz> [workdir]
// The quickstart code is extracted verbatim from README.md, so docs and test can't drift apart.
// With no real CLI in a clean container, the only backend is a local OpenAI-compatible fake
// (OPENAI_API_KEY + OPENAI_BASE_URL + OPENAI_MODEL, as the README documents).
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tgz = resolve(process.argv[2] ?? "");
if (!process.argv[2] || !existsSync(tgz)) { console.error("usage: node scripts/clean-room.mjs <cli-baton-*.tgz> [workdir]"); process.exit(2); }
const app = process.argv[3] ? resolve(process.argv[3]) : mkdtempSync(join(tmpdir(), "baton-clean-"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm", npx = process.platform === "win32" ? "npx.cmd" : "npx";
let failed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok || !detail ? "" : `\n${detail}`}`); if (!ok) failed++; };
const run = (cmd, args, env = {}) => spawnSync(cmd, args, { cwd: app, encoding: "utf8", env: { ...process.env, ...env }, shell: process.platform === "win32" && cmd !== process.execPath, timeout: 180000 });

// 1. The quickstart code, verbatim from the README.
const readme = readFileSync(join(ROOT, "README.md"), "utf8");
const block = [...readme.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]).find((c) => c.startsWith("// quickstart.mjs"));
check(!!block, "README has a quickstart.mjs block");
if (!block) process.exit(1);

// 2. A local OpenAI-compatible fake that answers like a model would.
const history = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const msgs = JSON.parse(body || "{}").messages ?? [];
    const all = msgs.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
    history.push(all);
    const last = msgs.at(-1)?.content ?? "";
    const text = /prime/i.test(last) ? JSON.stringify({ primes: [2, 3, 5] })
      : /deadline again/i.test(last) ? (/March 3/.test(all) ? "The deadline is March 3." : "I don't know the deadline.")
      : "Noted.";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "x", object: "chat.completion", model: "fake", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const env = { OPENAI_API_KEY: "sk-clean-room-fake", OPENAI_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, OPENAI_MODEL: "fake-model" };

try {
  // 3. The README's steps, in order.
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "clean-room-app", private: true, type: "module" }, null, 2));
  const inst = run(npm, ["install", "--no-audit", "--no-fund", tgz]);
  check(inst.status === 0, "npm install cli-baton (from the packed tarball)", inst.stderr);

  const det = run(npx, ["cli-baton", "detect"], env);
  check(det.status === 0 && /openai/i.test(det.stdout), "npx cli-baton detect finds the configured backend", det.stdout + det.stderr);

  const none = run(npx, ["cli-baton", "detect"], { OPENAI_API_KEY: "", PATH: dirname(process.execPath) });
  check(none.status === 0 || /hint|install|sign in|none/i.test(none.stdout + none.stderr), "detect with nothing installed explains what to do", none.stdout + none.stderr);

  writeFileSync(join(app, "quickstart.mjs"), block);
  const q = run(process.execPath, ["quickstart.mjs"], env);
  check(q.status === 0, "node quickstart.mjs exits 0", q.stdout + q.stderr);
  check(/\[\s*2,\s*3,\s*5\s*\]/.test(q.stdout), "structured call printed the validated primes", q.stdout);
  check(/March 3/.test(q.stdout), "the session remembered the deadline", q.stdout);
  check(existsSync(join(app, ".clibaton")), "state lives in .clibaton/ in the project, as documented");
} finally {
  server.close();
}
console.log(failed ? `\n${failed} check(s) failed in ${app}` : `\nclean-room quickstart passed (${app})`);
process.exitCode = failed ? 1 : 0;
