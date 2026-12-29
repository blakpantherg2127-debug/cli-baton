// `cli-baton install-skill` (D-180): a skill and a /baton command in Claude Code, and a skill or a
// custom prompt in Codex, whichever the installed Codex loads. Never over a file the user has;
// --uninstall removes exactly what was installed. A temporary HOME only; never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { plan, installSkill, uninstallSkill, describeInstall, skillBody } from "../src/skill-install.js";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));

function home({ claude = true, codex = true, codexSkills = true } = {}) {
  const h = mkdtempSync(join(tmpdir(), "skill-home-"));
  if (claude) mkdirSync(join(h, ".claude"));
  if (codex) mkdirSync(join(h, ".codex"));
  if (codex && codexSkills) mkdirSync(join(h, ".codex", "skills", ".system"), { recursive: true });
  return { h, env: { HOME: h, USERPROFILE: h }, state: join(h, "state") };
}

test("the plan follows what each agent supports: Claude Code a skill and /baton; Codex a skill when it loads skills, else a prompt", () => {
  const a = home();
  const p = plan(a.env);
  assert.deepEqual(p.map((x) => `${x.agent} ${x.kind} ${x.file.slice(a.h.length).replace(/\\/g, "/")}`), [
    "claude skill /.claude/skills/cli-baton/SKILL.md",
    "claude command /.claude/commands/baton.md",
    "codex skill /.codex/skills/cli-baton/SKILL.md"
  ]);
  assert.match(p[0].text, /^---\nname: cli-baton\ndescription: [^\n]+\n---\n/);
  const old = home({ codexSkills: false });
  assert.deepEqual(plan(old.env).filter((x) => x.agent === "codex").map((x) => x.kind), ["prompt"], "an older Codex gets a custom prompt");
  assert.match(plan(old.env).at(-1).file, /[\\/]\.codex[\\/]prompts[\\/]baton\.md$/);
  assert.deepEqual(plan(home({ claude: false, codex: false }).env), [], "no agent folders, nothing planned");
  // CLAUDE_CONFIG_DIR and CODEX_HOME move them.
  const c = home({ claude: false, codex: false });
  mkdirSync(join(c.h, "cc")); mkdirSync(join(c.h, "cx"));
  assert.deepEqual(plan({ ...c.env, CLAUDE_CONFIG_DIR: join(c.h, "cc"), CODEX_HOME: join(c.h, "cx") }).map((x) => x.file.slice(c.h.length).split(/[\\/]/)[1]), ["cc", "cc", "cx"]);
});

test("the skill maps plain words to cli-baton's existing commands, and adds no tool", () => {
  const b = skillBody("cli-baton");
  for (const cmd of ["continue --show", "sessions list", "hist latest", "relay --pickup --supervise", "quota", "--grep"]) assert.ok(b.includes(cmd), cmd);
  assert.match(b, /continue my last session/);
  assert.match(b, /finish this unattended/);
  assert.doesNotMatch(b, /mcpServers|mcp_servers/, "no MCP server or tool schema is registered");
});

test("install, then install again (unchanged), then uninstall removes exactly what was installed", () => {
  const a = home();
  const r = installSkill({ env: a.env, stateDir: a.state });
  assert.equal(r.installed.length, 3);
  for (const it of r.installed) assert.equal(readFileSync(it.file, "utf8"), it.text);
  assert.match(describeInstall(r), /in Claude Code, say "continue my last session with cli-baton" or type \/baton; in Codex, say "continue my last session with cli-baton"/);
  const again = installSkill({ env: a.env, stateDir: a.state });
  assert.equal(again.installed.length, 0);
  assert.equal(again.unchanged.length, 3);
  // A file of the user's beside them is left alone by uninstall.
  writeFileSync(join(a.h, ".claude", "commands", "mine.md"), "mine\n");
  const u = uninstallSkill({ stateDir: a.state });
  assert.equal(u.removed.length, 3);
  assert.ok(!existsSync(join(a.h, ".claude", "skills", "cli-baton")), "the skill's own folder goes too");
  assert.ok(existsSync(join(a.h, ".claude", "commands", "mine.md")));
  assert.deepEqual(uninstallSkill({ stateDir: a.state }), { removed: [], kept: [] });
});

test("a user's own file of the same name is never overwritten: refused and named", () => {
  const a = home();
  mkdirSync(join(a.h, ".claude", "commands"), { recursive: true });
  writeFileSync(join(a.h, ".claude", "commands", "baton.md"), "my own /baton\n");
  const r = installSkill({ env: a.env, stateDir: a.state });
  assert.equal(r.refused.length, 1);
  assert.equal(readFileSync(join(a.h, ".claude", "commands", "baton.md"), "utf8"), "my own /baton\n");
  assert.match(describeInstall(r), /✗ Claude Code command not installed: .*baton\.md already exists and isn't cli-baton's/);
  // Uninstall never removes it either, and keeps a cli-baton file the user edited since.
  writeFileSync(join(a.h, ".claude", "skills", "cli-baton", "SKILL.md"), "edited\n");
  const u = uninstallSkill({ stateDir: a.state });
  assert.ok(u.kept.some((f) => f.endsWith("SKILL.md")));
  assert.equal(readFileSync(join(a.h, ".claude", "commands", "baton.md"), "utf8"), "my own /baton\n");
});

test("an older cli-baton skill, unedited, is updated in place", () => {
  const a = home({ codex: false });
  installSkill({ env: a.env, stateDir: a.state, self: "npx cli-baton" });
  const r = installSkill({ env: a.env, stateDir: a.state, self: "cli-baton" });
  assert.equal(r.installed.length, 2);
  assert.equal(r.refused.length, 0);
});

test("nothing cli-baton tells an agent or a user fetches it from npm, where the name isn't ours yet (D-306)", () => {
  const a = home();
  installSkill({ env: a.env, stateDir: a.state, self: "cli-baton" });
  const skill = readFileSync(join(a.h, ".claude", "skills", "cli-baton", "SKILL.md"), "utf8");
  assert.doesNotMatch(skill, /npx/); assert.match(skill, /never download or install it yourself/);
  const root = new URL("../../../", import.meta.url), docs = readdirSync(new URL("docs/", root)).filter((f) => f.endsWith(".md") && f !== "DECISIONS.md").map((f) => `docs/${f}`);
  for (const f of ["README.md", "packages/core/README.md", "packages/jobs/README.md", "clients/python/cli_baton/__init__.py", "packages/core/src/dashboard.js", ".github/ISSUE_TEMPLATE/bug_report.yml", ...docs]) assert.doesNotMatch(readFileSync(new URL(f, root), "utf8"), /\bnpx (?:-y |--yes )?cli-baton|"-y", ?"cli-baton"|npm (?:i|install) (?:-g )?cli-baton/, f);
});

test("cli-baton install-skill and --uninstall, with --for", () => {
  const a = home();
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...a.env, XDG_STATE_HOME: a.state, LOCALAPPDATA: a.state, CLI_BATON_NO_TIP: "1" };
  const r = spawnSync(process.execPath, [CLI, "install-skill", "--for", "codex"], { env, encoding: "utf8", cwd: a.h });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /✓ Codex skill: /);
  assert.ok(!existsSync(join(a.h, ".claude", "skills")), "--for codex leaves Claude Code alone");
  const u = spawnSync(process.execPath, [CLI, "install-skill", "--uninstall"], { env, encoding: "utf8", cwd: a.h });
  assert.equal(u.status, 0);
  assert.match(u.stdout, /removed .*SKILL\.md/);
  assert.ok(!existsSync(join(a.h, ".codex", "skills", "cli-baton")));
  assert.ok(existsSync(join(a.h, ".codex", "skills", ".system")), "Codex's own skills are untouched");
});

test("cli-baton setup offers the skill; --yes installs it, --no-skill doesn't", () => {
  const a = home({ codex: false });
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...a.env, XDG_STATE_HOME: a.state, LOCALAPPDATA: a.state, CLI_BATON_NO_TIP: "1" };
  const no = spawnSync(process.execPath, [CLI, "setup", "--yes", "--no-watch", "--no-skill"], { env, encoding: "utf8", cwd: a.h });
  assert.ok(!existsSync(join(a.h, ".claude", "skills", "cli-baton")), no.stdout + no.stderr);
  const yes = spawnSync(process.execPath, [CLI, "setup", "--yes", "--no-watch"], { env, encoding: "utf8", cwd: a.h });
  assert.match(yes.stdout, /✓ Claude Code skill: /, yes.stdout + yes.stderr);
  assert.ok(existsSync(join(a.h, ".claude", "skills", "cli-baton", "SKILL.md")));
});
