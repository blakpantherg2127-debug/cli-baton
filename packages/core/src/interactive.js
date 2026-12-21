// Interactive continue: write the handoff into the project and open the next agent's own
// interactive UI with "read the handoff and continue" as its first message. The user then works
// there as usual (approvals, edits, everything the agent normally asks), and a later
// `cli-baton continue` merges that session's turns back into the same cli-baton session (lineage).
import { spawn } from "node:child_process";
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { resolveCommand } from "./process.js";
import { claudeBin } from "./adapters/claude.js";
import { codexBin } from "./adapters/codex.js";
import { geminiBin } from "./adapters/gemini-cli.js";
import { agyBin } from "./adapters/agy.js";
import { opencodeBin } from "./adapters/opencode.js";
import { piBin } from "./adapters/pi.js";
import { renderWorkspace } from "./workspace.js";
import { GatewayError } from "./errors.js";
import { lessonsFor } from "./lessons.js";

/** How each agent starts its interactive UI with a first message. */
export const INTERACTIVE = {
  claude: { bin: claudeBin, args: (model, prompt) => [...(model ? ["--model", model] : []), prompt], tool: "claude", name: "Claude Code" },
  codex: { bin: codexBin, args: (model, prompt) => [...(model ? ["-m", model] : []), prompt], tool: "codex", name: "Codex" },
  "gemini-cli": { bin: geminiBin, args: (model, prompt) => [...(model ? ["-m", model] : []), "-i", prompt], tool: "gemini", name: "Gemini CLI" },
  agy: { bin: agyBin, args: (model, prompt) => [...(model ? ["--model", model] : []), "-i", prompt], tool: "agy", name: "Antigravity" },
  // Experimental (D-181): from each tool's docs. OpenCode's terminal UI takes no model flag; its own setting applies.
  opencode: { bin: opencodeBin, args: (model, prompt) => ["--prompt", prompt], tool: "opencode", name: "OpenCode" },
  pi: { bin: piBin, args: (model, prompt) => [...(model ? ["--model", model] : []), prompt], tool: "pi", name: "Pi" }
};

const MAX_TRANSCRIPT_CHARS = 400_000;

const lineagePath = (gw) => join(gw.stateDir, "continue.json");
export function readLineage(gw) {
  if (!gw.stateDir || !existsSync(lineagePath(gw))) return null;
  try { return JSON.parse(readFileSync(lineagePath(gw), "utf8")); } catch { return null; }
}
export function writeLineage(gw, lineage) {
  if (!gw.stateDir) return;
  mkdirSync(gw.stateDir, { recursive: true });
  writeFileSync(lineagePath(gw), JSON.stringify(lineage, null, 2));
}

/** Writes .clibaton/handoff.md and .clibaton/transcript.md (and keeps .clibaton out of git). */
/** Keeps cli-baton's state folder out of git (it holds sessions and handoffs). */
export function ignoreStateDir(gw) {
  if (!gw.stateDir) return;
  mkdirSync(gw.stateDir, { recursive: true });
  const ignore = join(gw.stateDir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "# cli-baton state: sessions, handoffs, memory. Not for version control.\n*\n");
}

export async function writeHandoffFiles(gw, id, { fromName, cwd, tool, brief }) {
  if (!gw.stateDir) throw new GatewayError("interactive continue needs a state folder (stateDir)", { code: "CONFIG_INVALID" });
  ignoreStateDir(gw);
  const session = gw.sessionStore.load(id);
  const h = await gw.sessions.handoff(id, { ...(cwd ? { cwd } : {}), ...(tool ? { tool } : {}) });
  const ws = session.workspace ? `\n\n## Workspace state (last recorded)\n${renderWorkspace(session.workspace, { diff: false })}` : "";
  const learned = gw.noLessons ? null : lessonsFor(gw).render();
  const lessons = learned ? `\n\n## This project\n${learned}` : "";
  const handoff = `# Handoff: continue this task\n\nThis work started in ${fromName}. Below is what you need to carry on: the goal, decisions and corrections (the later one wins), what's done, what's open, and the files involved. The full earlier conversation is in \`.clibaton/transcript.md\` if you need a detail. Check the repo's current state before changing anything.\n\n${h.text}${ws}${lessons}${brief ? `\n\n${brief}` : ""}\n`;
  let transcript = session.turns.map((t) => `### ${t.role === "user" ? "User" : t.role === "system" ? "Summary of earlier conversation" : `Assistant${t.target ? ` (${t.target})` : ""}`}\n\n${t.text}`).join("\n\n");
  if (transcript.length > MAX_TRANSCRIPT_CHARS) transcript = `(earlier turns omitted)\n\n${transcript.slice(-MAX_TRANSCRIPT_CHARS)}`;
  writeFileSync(join(gw.stateDir, "handoff.md"), handoff);
  writeFileSync(join(gw.stateDir, "transcript.md"), `# Earlier conversation (${session.turns.length} turns)\n\n${transcript}\n`);
  return { handoffPath: join(gw.stateDir, "handoff.md"), transcriptPath: join(gw.stateDir, "transcript.md"), turns: session.turns.length };
}

export function firstMessage(next) {
  return `Read .clibaton/handoff.md first: it's the handoff from the previous agent on this task. Then check the current state of the repo and continue the task.${next ? ` Next step from me: ${next}` : ""}`;
}

/** The command that opens this target interactively, or null if it has no interactive UI. */
export function interactiveCommand(gw, targetId, prompt) {
  const t = gw.config.targets[targetId];
  const spec = t && INTERACTIVE[t.adapter];
  if (!spec) return null;
  const bin = t.bin ?? spec.bin(gw.env);
  if (!bin) return null;
  return { ...resolveCommand(bin, spec.args(t.model, prompt)), tool: spec.tool, name: spec.name, target: targetId };
}

/** Opens the agent in this terminal and waits for the user to leave it. Resolves to the exit code. */
export function runInteractive(cmd, { cwd, env, spawnFn = spawn }) {
  return new Promise((done) => {
    const child = spawnFn(cmd.command, cmd.args, { cwd, env, stdio: "inherit" });
    child.on("error", (e) => done({ code: -1, error: e }));
    child.on("exit", (code) => done({ code: code ?? 0 }));
  });
}
