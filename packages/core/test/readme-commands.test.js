// Every `cli-baton …` command in the README exists, with the options it shows: a new user copies
// them as they are. Read from the README's code blocks and inline code, checked against the CLI's
// own help (`help all`, and `help <command>` where it has one). No agent runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
// The README and the full guide, which holds what the README leaves out (D-232).
const README = ["README.md", "docs/GUIDE.md", "docs/LIBRARY.md"].map((f) => readFileSync(fileURLToPath(new URL(`../../../${f}`, import.meta.url)), "utf8")).join("\n");
const home = mkdtempSync(join(tmpdir(), "readme-cmds-"));
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "s"), LOCALAPPDATA: join(home, "l") };
const helpOf = (...a) => { const r = spawnSync(process.execPath, [CLI, "help", ...a], { cwd: home, encoding: "utf8", env }); return `${r.stdout}\n${r.stderr}`; };

/** `cli-baton <rest>` from fenced code (bash, sh, powershell) and from inline code, comments cut. */
export function readmeCommands(md) {
  const out = [];
  for (const block of md.matchAll(/```(?:bash|sh|powershell|console)?\n([\s\S]*?)```/g)) {
    for (const line of block[1].split("\n")) {
      const m = /(?:^|[\s;|&])(?:npx (?:-y )?)?cli-baton\s+([^#]*)/.exec(line.replace(/\s+#.*$/, ""));
      if (m) out.push(m[1].trim());
    }
  }
  for (const m of md.matchAll(/`(?:npx (?:-y )?)?cli-baton ([^`]+)`/g)) out.push(m[1].trim());
  return out.filter(Boolean);
}

test("the README's commands are found: code blocks and inline code", () => {
  const found = readmeCommands("```bash\ncli-baton relay --pickup   # finish it\nnpx -y cli-baton mcp\n```\nRun `cli-baton models --order a,b` or `npx cli-baton quota`.");
  assert.deepEqual(found, ["relay --pickup", "mcp", "models --order a,b", "quota"]);
});

/** What in `md` the help text doesn't back: unknown commands, and options no help mentions. */
function readmeProblems(md, all, subHelpOf) {
  const subHelp = new Map();
  const problems = [];
  for (const c of readmeCommands(md)) {
    const sub = c.split(/\s+/)[0];
    // A command is listed as "  <name> …" at the start of a help line.
    if (!new RegExp(`^\\s+${sub.replace(/[-]/g, "\\-")}(?:\\s|$)`, "m").test(all)) { problems.push(`no command "${sub}" in help all (README: cli-baton ${c})`); continue; }
    if (!subHelp.has(sub)) subHelp.set(sub, subHelpOf(sub));
    for (const word of c.split(/\s+/).filter((w) => w.startsWith("--"))) {
      const flag = word.replace(/[=,.;:)\]]+.*$/, "");
      if (!all.includes(flag) && !subHelp.get(sub).includes(flag)) problems.push(`no option ${flag} for "${sub}" in its help (README: cli-baton ${c})`);
    }
  }
  return problems;
}

test("every cli-baton command and option the README shows is in the CLI's help", () => {
  const all = helpOf("all");
  assert.match(all, /relay/, "help all printed");
  assert.ok(readmeCommands(README).length >= 25, "the README names its commands");
  assert.deepEqual(readmeProblems(README, all, (sub) => helpOf(sub)), []);
});

test("a command or an option the CLI doesn't have is caught", () => {
  const all = "  relay \"<goal>\" --verify <cmd>\n  quota\n";
  const md = "```bash\ncli-baton relay --verify x --no-such-flag\ncli-baton teleport\n```";
  assert.deepEqual(readmeProblems(md, all, () => ""), [
    'no option --no-such-flag for "relay" in its help (README: cli-baton relay --verify x --no-such-flag)',
    'no command "teleport" in help all (README: cli-baton teleport)'
  ]);
});

test("a new user reads, before the first command, where a relay works and how it knows it is done", async () => {
  const { readFileSync } = await import("node:fs");
  const md = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
  const start = md.slice(md.indexOf("## Start here"), md.indexOf("## The commands you'll use"));
  assert.match(start, /git project with at least one commit/, "what a relay needs, said where installing starts");
  assert.match(start, /test command/); assert.match(start, /--verify/);
  assert.match(md, /not signed in/, "README says doctor and status show an agent that isn't signed in");
});
