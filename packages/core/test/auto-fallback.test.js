// Auto mode's safety net (D-188): a Claude Code or Codex too old for auto mode runs editing turns
// with safe permissions instead of failing them, and cli-baton says so in the relay's start line,
// in `doctor` and on the dashboard. Only the fake CLIs run here (their modern and legacy help text).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { claudeHasAuto, codexHasAuto, effectivePermissions, fallbackLine } from "../src/permissions.js";
import { createGateway } from "../src/index.js";
import { createFakeCli, FAKE_CLI_PATH } from "../src/testing/index.js";
import { clearProbeCache } from "../src/probe.js";
import { dashboardReport } from "../src/dashboard.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));

test("auto support is read from each CLI's help: Claude's --permission-mode choices, Codex's exec --approve-for-me", () => {
  assert.equal(claudeHasAuto('  --permission-mode <mode>  Permission mode (choices: "acceptEdits", "auto", "plan")\n  --model <m>'), true);
  assert.equal(claudeHasAuto('  --permission-mode <mode>  Permission mode (choices: "acceptEdits", "plan")\n  --verbose  automatic output'), false, "\"auto\" elsewhere in the help doesn't count");
  assert.equal(claudeHasAuto("Usage: claude [options]\n  --model <m>\n"), false);
  assert.equal(claudeHasAuto(""), null, "help not read: unknown");
  assert.equal(codexHasAuto("  --json\n  --approve-for-me  Let the reviewer approve\n"), true);
  assert.equal(codexHasAuto("  --json\n"), false);
  assert.equal(codexHasAuto(" "), null);
});

test("what an editing turn runs with: auto falls back to safe only on a Claude Code or Codex too old for it", () => {
  assert.deepEqual(effectivePermissions("auto", "claude", true), { mode: "auto", label: "auto", fellBack: false });
  assert.deepEqual(effectivePermissions("auto", "claude", false), { mode: "safe", label: "auto → safe: CLI too old", fellBack: true });
  assert.deepEqual(effectivePermissions("auto", "codex", null), { mode: "auto", label: "auto", fellBack: false }, "unknown: auto, as before");
  assert.equal(effectivePermissions("auto", "gemini-cli", true).label, "safe", "a CLI with no auto mode of its own runs safe (D-184)");
  assert.equal(effectivePermissions("full", "claude", false).label, "full");
  assert.equal(effectivePermissions("safe", "codex", true).label, "safe");
  assert.equal(fallbackLine([{ adapter: "claude", fellBack: false }]), "");
  assert.match(fallbackLine([{ adapter: "codex", version: "0.40.0", fellBack: true }]), /^Codex 0\.40\.0 is too old for auto mode, so it runs with safe permissions .*Update it/);
  assert.match(fallbackLine([{ adapter: "claude", version: "1.0.0", fellBack: true }, { adapter: "codex", version: "0.40.0", fellBack: true }, { adapter: "codex", version: "0.40.0", fellBack: true }]), /^Claude Code 1\.0\.0 and Codex 0\.40\.0 are too old for auto mode, so they run/);
});

/** One editing turn on the fake `kind`, modern or legacy; returns the editing call's arguments and the gateway's report. */
async function editTurn(kind, legacy) {
  clearProbeCache();
  const fake = createFakeCli();
  const cwd = mkdtempSync(join(tmpdir(), "autofb-"));
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: kind, ...(legacy ? { FAKE_CLI_LEGACY: "1" } : {}) };
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, env, config: { targets: { t: { adapter: kind, model: "m", bin: fake.bin } }, aliases: { a: ["t"] } } });
  try {
    const r = await gw.run("a", "edit something", { mode: "agent", cwd, allowEdits: true });
    const edit = fake.calls().filter((c) => !c.args.includes("--version") && !c.args.includes("--help")).at(-1).args.join(" ");
    return { r, edit, modes: await gw.permissionModes() };
  } finally { await gw.close(); }
}

test("Claude Code: a version with auto mode gets --permission-mode auto; an older one gets acceptEdits, and the turn still works", async () => {
  const modern = await editTurn("claude", false);
  assert.match(modern.edit, /--permission-mode auto/);
  assert.deepEqual(modern.modes.map((m) => [m.adapter, m.label]), [["claude", "auto"]]);
  const old = await editTurn("claude", true);
  assert.match(old.edit, /--permission-mode acceptEdits/);
  assert.doesNotMatch(old.edit, /--permission-mode auto|--dangerously-skip-permissions/);
  assert.match(old.r.text, /^fake claude/, "the turn answered");
  assert.deepEqual(old.modes.map((m) => [m.adapter, m.label, m.fellBack, m.version]), [["claude", "auto → safe: CLI too old", true, "1.0.0"]]);
});

test("Codex: a version with --approve-for-me gets the automatic reviewer; an older one gets the sandbox alone, and the turn still works", async () => {
  const modern = await editTurn("codex", false);
  assert.match(modern.edit, /approvals_reviewer="auto_review"/);
  assert.match(modern.edit, /sandbox_mode="workspace-write"/);
  const old = await editTurn("codex", true);
  assert.match(old.edit, /sandbox_mode="workspace-write"/);
  assert.doesNotMatch(old.edit, /auto_review|approval_policy|--dangerously-bypass/);
  assert.match(old.r.text, /^fake codex/);
  assert.equal(old.modes[0].label, "auto → safe: CLI too old");
});

test("the dashboard's agents and `doctor` show each agent's permission mode, and an old CLI's fallback", async () => {
  clearProbeCache();
  const fake = createFakeCli();
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...fake.env, FAKE_CLI_KIND: "codex", FAKE_CLI_LEGACY: "1" };
  const gw = await createGateway({ detect: false, stateDir: false, sharedStateDir: false, env, config: { targets: { x: { adapter: "codex", model: "m", bin: fake.bin } } } });
  try {
    const d = await dashboardReport(gw, { cwds: [], quota: false, sessions: false });
    assert.equal(d.agents[0].permissions, "auto → safe: CLI too old");
  } finally { await gw.close(); }

  const home = mkdtempSync(join(tmpdir(), "autofb-doctor-"));
  const cfg = join(home, "clibaton.config.json");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(cfg, JSON.stringify({ targets: { x: { adapter: "codex", model: "m", bin: FAKE_CLI_PATH } } }));
  const run = (legacy) => spawnSync(process.execPath, [CLI, "doctor", "--config", cfg], { cwd: home, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "s"), LOCALAPPDATA: join(home, "l"), CODEX_BIN: FAKE_CLI_PATH, FAKE_CLI_KIND: "codex", CLI_BATON_PERMISSIONS: "", ...(legacy ? { FAKE_CLI_LEGACY: "1" } : {}) } }).stdout;
  assert.match(run(true), /codex[\s\S]*permissions: auto → safe: CLI too old \(update Codex for auto mode/);
  assert.match(run(false), /codex[\s\S]*permissions: auto\n/);
});

test("relay: the start line says once when a CLI is too old for auto mode, and nothing when none is", async () => {
  const { execFileSync } = await import("node:child_process");
  const { writeFileSync, readFileSync } = await import("node:fs");
  const { relay } = await import("../src/relay.js");
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  for (const old of [true, false]) {
    const dir = mkdtempSync(join(tmpdir(), "autofb-relay-"));
    git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "T"); git(dir, "config", "user.email", "t@example.invalid");
    writeFileSync(join(dir, "steps.txt"), "");
    writeFileSync(join(dir, "check.js"), "const n=require('fs').readFileSync('steps.txt','utf8').split('\\n').filter(Boolean).length; if(n<1) process.exit(1);\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "init");
    const aa = { id: "aa", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }), async invoke(req) { const f = join(req.cwd, "steps.txt"); writeFileSync(f, `${readFileSync(f, "utf8")}step\n`); return { text: "ok" }; } };
    const gw = await createGateway({ adapters: [aa], detect: false, stateDir: join(dir, ".clibaton"), sharedStateDir: false, config: { targets: { aa: { adapter: "aa", provider: "aa" } } } });
    // As a gateway whose Codex is old (or new) would answer; probing the real CLI is tested above.
    gw.permissionModes = async () => [{ adapter: "codex", version: "0.40.0", ...effectivePermissions("auto", "codex", !old) }];
    const info = [];
    try {
      await relay(gw, { verifyRequirements: false, learn: false, out: { write() {} }, info: (s) => info.push(s), cwd: dir, goal: "Write a step.", verify: "node check.js", on: ["aa"], worktree: true, id: `t${old ? 1 : 2}`, worktreeDir: mkdtempSync(join(tmpdir(), "autofb-wt-")), setup: "none" });
      const text = info.join("\n");
      assert.match(text, /Agents run in auto mode/);
      assert.equal((text.match(/too old for auto mode/g) ?? []).length, old ? 1 : 0);
      if (old) assert.match(text, /Codex 0\.40\.0 is too old for auto mode, so it runs with safe permissions/);
    } finally { await gw.close(); }
  }
});
