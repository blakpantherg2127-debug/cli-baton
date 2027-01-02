// `cli-baton install-skill` (D-180): pick up a session from inside the agent, in plain words. Most
// people work in Claude Code's or Codex's own window, not a terminal, so cli-baton installs a skill
// there that runs its existing commands: continue, relay --pickup, hist, sessions and quota.
//   Claude Code: a skill (<config>/skills/cli-baton/SKILL.md) and a /baton command (<config>/commands/baton.md).
//   Codex: a skill (<CODEX_HOME>/skills/cli-baton/SKILL.md) where this Codex loads skills, which shows
//   as its own skills folder with the skills it installs itself (skills/.system); otherwise a custom
//   prompt (<CODEX_HOME>/prompts/baton.md, run as /prompts:baton).
// A skill costs nothing while unused: the agent reads its one-line description, and its body only
// when asked; no tool schema is added. A file of the same name the user already has is never
// replaced. What was installed is recorded, so --uninstall removes exactly that.
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, rmdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { homeOf } from "./home.js";

export const claudeDir = (env = process.env) => env.CLAUDE_CONFIG_DIR || join(homeOf(env), ".claude");
export const codexDir = (env = process.env) => env.CODEX_HOME || join(homeOf(env), ".codex");

const sha = (s) => createHash("sha256").update(s).digest("hex");

const RUN = (self) => `Run cli-baton's commands in the user's project folder with your shell tool. If \`${self}\` is not found, say so and stop: never download or install it yourself.`;

/** What the skill tells the agent: plain words in, cli-baton commands out. */
export function skillBody(self = "cli-baton") {
  return `${RUN(self)}

When the user asks, in their own words:
- "continue my last session", "pick up where Claude left off" (or Codex, Gemini, another agent): run \`${self} continue --show\` (when they name the agent, add \`--from claude\`, or codex, agy, gemini, opencode, pi). It prints the handoff of the latest session in this folder: the goal, decisions, what's done and what's open. Read it, check the repository's state, and carry on with the work yourself.
- "show my sessions", "what was I doing": run \`${self} sessions list\`, then \`${self} hist <id>\` for the user's prompts of a session, numbered by turn. The newest session listed is usually this very conversation: show the one before it (found for real: \`hist latest\` from inside Claude Code showed the request that asked).
- an exact earlier turn ("what did I say about the schema?"): \`${self} hist latest --grep <word>\`, or \`${self} hist <session> <N>\` for one turn in full.
- "finish this unattended", "finish it while I'm away": run \`${self} relay --pickup --supervise\` in the background (it can take hours; don't wait for it). It works on a branch of its own and checks the work with the session's own test command; tell the user it started and that \`${self} dashboard\` shows how it's going.
- "how much usage is left", "when does my limit reset": run \`${self} quota\` and answer from it.

Never pass a secret on the command line. If a command fails, show the user its message: it says what to do next.`;
}

/** The files install-skill writes for each agent, given what this machine's agent supports. */
export function plan(env = process.env, { self = "cli-baton" } = {}) {
  const desc = "Continue, inspect or finish a coding session with cli-baton when an agent hit its usage limit: continue my last session, show my sessions, finish this unattended, how much usage is left.";
  const skill = `---\nname: cli-baton\ndescription: ${desc}\n---\n\n${skillBody(self)}\n`;
  const out = [];
  const cl = claudeDir(env);
  if (existsSync(cl)) {
    out.push({ agent: "claude", kind: "skill", file: join(cl, "skills", "cli-baton", "SKILL.md"), text: skill });
    out.push({ agent: "claude", kind: "command", file: join(cl, "commands", "baton.md"), text: `---\ndescription: cli-baton: continue, show or finish a session (say what you want after /baton)\nargument-hint: [continue | sessions | finish | quota]\n---\n\n${skillBody(self)}\n\nThe user asked: $ARGUMENTS\n` });
  }
  const cx = codexDir(env);
  if (existsSync(cx)) {
    // This Codex loads skills when it keeps its own skills there (skills/.system); else a custom prompt.
    const skills = existsSync(join(cx, "skills", ".system"));
    out.push(skills
      ? { agent: "codex", kind: "skill", file: join(cx, "skills", "cli-baton", "SKILL.md"), text: skill }
      : { agent: "codex", kind: "prompt", file: join(cx, "prompts", "baton.md"), text: `---\ndescription: cli-baton: continue, show or finish a session\nargument-hint: [continue | sessions | finish | quota]\n---\n\n${skillBody(self)}\n\nThe user asked: $ARGUMENTS\n` });
  }
  return out;
}

/** Where install-skill records what it wrote. */
export const manifestPath = (stateDir) => join(stateDir, "installed-skills.json");
function readManifest(stateDir) { try { return JSON.parse(readFileSync(manifestPath(stateDir), "utf8")); } catch { return { files: [] }; } }
function writeManifest(stateDir, m) { mkdirSync(stateDir, { recursive: true }); writeFileSync(manifestPath(stateDir), JSON.stringify(m, null, 1)); }

/**
 * Installs the skill and command files. A file that exists and isn't one cli-baton wrote is never
 * replaced: it is refused and named. Returns { installed, refused, unchanged, none }.
 */
export function installSkill({ env = process.env, stateDir, self = "cli-baton", agents = null } = {}) {
  const m = readManifest(stateDir);
  const mine = new Map(m.files.map((f) => [f.file, f.sha]));
  const res = { installed: [], refused: [], unchanged: [], none: false };
  const items = plan(env, { self }).filter((x) => !agents || agents.includes(x.agent));
  if (!items.length) { res.none = true; return res; }
  for (const it of items) {
    if (existsSync(it.file)) {
      const cur = readFileSync(it.file, "utf8");
      if (cur === it.text) { res.unchanged.push(it); if (!mine.has(it.file)) mine.set(it.file, sha(cur)); continue; }
      // Ours from an earlier version, unedited since: replaced. Anything else is the user's.
      if (mine.get(it.file) !== sha(cur)) { res.refused.push(it); continue; }
    }
    mkdirSync(dirname(it.file), { recursive: true });
    writeFileSync(it.file, it.text);
    mine.set(it.file, sha(it.text));
    res.installed.push(it);
  }
  writeManifest(stateDir, { files: [...mine].map(([file, h]) => ({ file, sha: h })) });
  return res;
}

/** The files install-skill wrote, as its list in the state folder has them. */
export function installedSkillFiles(stateDir) { return readManifest(stateDir).files.map((f) => f.file); }

/** Removes exactly what install-skill wrote, unless the user has edited it since. */
export function uninstallSkill({ stateDir } = {}) {
  const m = readManifest(stateDir);
  const res = { removed: [], kept: [] };
  for (const f of m.files) {
    if (!existsSync(f.file)) continue;
    if (sha(readFileSync(f.file, "utf8")) !== f.sha) { res.kept.push(f.file); continue; }
    rmSync(f.file, { force: true });
    res.removed.push(f.file);
    // The skill's own folder goes too when it is empty now, and so do skills/ and commands/ when
    // nothing else is in them (cli-baton made them if Claude Code hadn't); the agent's own folder stays (D-212).
    let dir = dirname(f.file);
    for (let i = 0; i < 2 && /[\\/](?:cli-baton|skills|commands)$/.test(dir); i++, dir = dirname(dir)) {
      try { if (readdirSync(dir).length) break; rmdirSync(dir); } catch { break; }
    }
  }
  writeManifest(stateDir, { files: m.files.filter((f) => res.kept.includes(f.file)) });
  return res;
}

const label = (it) => `${it.agent === "claude" ? "Claude Code" : "Codex"} ${it.kind}`;

/** The plain-text report of an install. */
export function describeInstall(r) {
  if (r.none) return "Neither Claude Code nor Codex is set up on this machine (no ~/.claude or ~/.codex folder), so nothing was installed.";
  const lines = [];
  for (const it of r.installed) lines.push(`✓ ${label(it)}: ${it.file}`);
  for (const it of r.unchanged) lines.push(`· ${label(it)} already installed: ${it.file}`);
  for (const it of r.refused) lines.push(`✗ ${label(it)} not installed: ${it.file} already exists and isn't cli-baton's. Rename or remove it, then run this again.`);
  const ok = [...r.installed, ...r.unchanged];
  if (ok.length) {
    const how = [];
    if (ok.some((x) => x.agent === "claude")) how.push("in Claude Code, say \"continue my last session with cli-baton\" or type /baton");
    if (ok.some((x) => x.agent === "codex")) how.push(ok.some((x) => x.agent === "codex" && x.kind === "skill") ? "in Codex, say \"continue my last session with cli-baton\"" : "in Codex, type /prompts:baton");
    lines.push(`Now ${how.join("; ")}. Remove it with cli-baton install-skill --uninstall.`);
  }
  return lines.join("\n");
}
