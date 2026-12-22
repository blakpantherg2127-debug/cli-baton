// D-215: what a normal user tripped over on a real project (C:\Chouse, a session cut off mid-work and
// picked up with plain `cli-baton relay --pickup`), each fixed and checked here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createGateway } from "../src/index.js";
import { relay, readRelay } from "../src/relay.js";
import { fromClaudeCode, fromCodexRollout } from "../src/spec.js";
import { Session, SessionStore } from "../src/sessions.js";
import { buildSkeleton, renderHandoff, notAFact } from "../src/handoff.js";
import { shellForScript } from "../src/process.js";

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const quiet = { verifyRequirements: false, out: { write() {} }, info: () => {} };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "real-use-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.invalid");
  writeFileSync(join(dir, "steps.txt"), "");
  writeFileSync(join(dir, "check.js"), "const n = require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length; console.log(n >= 3 ? '# pass 1\\n# fail 0' : 'not ok 1 - needs 3 steps\\n# pass 0\\n# fail 1'); process.exit(n >= 3 ? 0 : 1);\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}
async function gatewayWith(dir, write) {
  const a = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true }), invoke: async (req) => { write(req.cwd); return { text: "done", usage: { input: 1, output: 1 } }; } };
  return createGateway({ adapters: [a], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
}

test("an in-place relay that ends done says the checkout is on its branch with the work, and how to keep or drop it", async () => {
  const dir = repo();
  const gw = await gatewayWith(dir, (cwd) => writeFileSync(join(cwd, "steps.txt"), "a\nb\nc\n"));
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", setup: "none" });
    assert.equal(r.status, "done");
    const st = readRelay(gw);
    assert.equal(git(dir, "branch", "--show-current"), st.branch, "the finished work is what the user sees");
    assert.match(st.summary, new RegExp(`Your checkout is on ${st.branch}, the relay's branch, with the finished work \\(it was on main\\)\\. To keep the work: \`git switch main\` then \`git merge ${st.branch}\`\\. To drop it: \`git switch main\` then \`git branch -D ${st.branch}\``));
  } finally { await gw.close(); }
});

test("an in-place relay that stops short leaves the checkout on its branch, and says so and how to go back", async () => {
  const dir = repo();
  const gw = await gatewayWith(dir, (cwd) => writeFileSync(join(cwd, "steps.txt"), `${readFileSync(join(cwd, "steps.txt"), "utf8")}x\n`));
  try {
    const r = await relay(gw, { ...quiet, cwd: dir, goal: "Write three steps.", verify: "node check.js", setup: "none", maxTurns: 1 });
    assert.notEqual(r.status, "done");
    const st = readRelay(gw);
    assert.equal(git(dir, "branch", "--show-current"), st.branch);
    assert.match(st.summary, /Your checkout is on baton\/relay-[\w-]+, the relay's branch \(it was on main\), so you can look at the work\. `git switch main` goes back; `cli-baton relay --resume` carries on\./);
  } finally { await gw.close(); }
});

// Claude Code's own log lines, reduced to what the importer reads.
const line = (type, content, extra = {}) => JSON.stringify({ type, timestamp: "2026-12-22T08:00:00Z", sessionId: "s1", cwd: "C:\\proj", message: { role: type, content }, ...extra });

test("how a session ended: a finished answer isn't handed over as 'in progress, finish this first'", () => {
  const finished = [line("user", "fix the paging bug"), line("assistant", [{ type: "tool_use", name: "Edit", input: {} }]), line("user", [{ type: "tool_result", content: "ok" }]), line("assistant", [{ type: "text", text: "Fixed: pages now start at 1. All 12 tests pass." }])].join("\n");
  const cut = [line("user", "fix the paging bug"), line("assistant", [{ type: "text", text: "I'll change src/page.js." }, { type: "tool_use", name: "Edit", input: {} }]), line("user", [{ type: "tool_result", content: "ok" }])].join("\n");
  const view = (text) => { const s = new Session("x"); for (const r of fromClaudeCode(text)) s.apply(r); return s; };
  const a = view(finished), b = view(cut);
  assert.equal(a.meta.ended, "answer");
  assert.equal(b.meta.ended, "work");
  const ha = renderHandoff(buildSkeleton(a), { from: "claude", turns: a.turns.length });
  const hb = renderHandoff(buildSkeleton(b), { from: "claude", turns: b.turns.length });
  assert.doesNotMatch(ha, /In progress when the session stopped/);
  assert.match(ha, /The session ended on a finished answer, not mid-work\. Its last words: .*All 12 tests pass/);
  assert.match(hb, /In progress when the session stopped \(finish this first\): I'll change src\/page\.js\./);
  // Codex: a function call last is mid-work, an assistant message last is an answer.
  const ev = (type, payload) => JSON.stringify({ type, timestamp: "2026-12-22T08:00:00Z", payload });
  const codex = (tail) => { const s = new Session("c"); for (const r of fromCodexRollout([ev("session_meta", { id: "t1", cwd: "C:\\proj" }), ev("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "fix it" }] }), ...tail].join("\n"))) s.apply(r); return s.meta.ended; };
  assert.equal(codex([ev("response_item", { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["npm", "test"] }), call_id: "c1" })]), "work");
  assert.equal(codex([ev("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] })]), "answer");
});

test("an order to do something once (push, deploy, merge…) is never handed over as a standing fact", () => {
  for (const t of ["Commit these changes to main and push to origin.", "push it to origin", "Now deploy it to staging.", "Please merge the PR.", "Ok, delete the old reports folder."]) assert.equal(notAFact(t, true), true, t);
  for (const t of ["Never push to main without a review.", "The API key lives in .env, not in git."]) assert.equal(notAFact(t, true), false, t);
});

test("an imported session keeps .clibaton out of git (continue --show left it in the user's git status)", () => {
  const dir = repo();
  const store = new SessionStore({ dir: join(dir, ".clibaton"), redact: (s) => s });
  store.append("s1", { type: "turn", role: "user", text: "hi there" });
  assert.equal(readFileSync(join(dir, ".clibaton", ".gitignore"), "utf8").trim().split("\n").at(-1), "*");
  assert.equal(git(dir, "status", "--porcelain"), "", "nothing new in git status");
  // A state folder not named .clibaton (a project root, say) gets no ignore file.
  const other = mkdtempSync(join(tmpdir(), "state-"));
  new SessionStore({ dir: other, redact: (s) => s }).append("s2", { type: "turn", role: "user", text: "hi there" });
  assert.equal(existsSync(join(other, ".gitignore")), false);
});

test("Windows: a program that is a '#!' script on PATH runs through sh (a ~/bin/make wrapper)", (t) => {
  if (process.platform !== "win32") { assert.equal(shellForScript("make"), null); return; }
  const bin = mkdtempSync(join(tmpdir(), "bin-"));
  writeFileSync(join(bin, "fakemake"), "#!/bin/sh\necho fake make ran\n");
  const env = { ...process.env, PATH: `${bin};${process.env.PATH}` };
  const sh = shellForScript("fakemake", env);
  if (!sh) return t.skip("no Git sh on this machine");
  assert.match(sh, /sh\.exe$/i);
  assert.equal(shellForScript("node", env), null, "a real Windows program runs as before");
  assert.equal(shellForScript("no-such-program-xyz", env), null);
  mkdirSync(join(bin, "sub"), { recursive: true });
});
