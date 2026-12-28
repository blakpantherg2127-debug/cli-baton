#!/usr/bin/env node
// A relay in a real process of its own, for crash drills: `node relay-child.mjs <repo> <marker-dir> [--resume]`.
// Stand-in agents write one step per turn. On turn 2, the first time only, the agent writes part of
// its edit and then the whole process is killed with SIGKILL (no cleanup, no finally blocks), the
// way an out-of-memory kill or a closed terminal ends it.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createGateway } from "../../src/index.js";
import { relay } from "../../src/relay.js";
import { runProcess } from "../../src/process.js";

const [dir, marker, ...flags] = process.argv.slice(2);
const killOn = Number(process.env.KILL_ON_TURN ?? 2);
const killTimes = Number(process.env.KILL_TIMES ?? 1);

function agent(id) {
  return {
    id, kind: "cli",
    capabilities: () => ({ agentMode: true, cost: { billing: "subscription" }, quotaScope: "target" }),
    async invoke(req) {
      const f = join(req.cwd, "steps.txt");
      const lines = readFileSync(f, "utf8").split("\n").filter(Boolean).filter((l) => !l.startsWith("partial"));
      const turn = lines.length + 1;
      const kills = existsSync(join(marker, "kills")) ? Number(readFileSync(join(marker, "kills"), "utf8")) : 0;
      if (turn === killOn && kills < killTimes) {
        writeFileSync(f, `${readFileSync(f, "utf8")}partial ${id} edit\n`);
        writeFileSync(join(marker, "kills"), String(kills + 1));
        // LEAVE_AGENT: the agent's own program is still at work when the relay dies, as a real CLI is.
        // It writes its pid, then edits the project a few seconds later.
        if (process.env.LEAVE_AGENT) {
          runProcess({ bin: process.execPath, args: ["-e", `require("fs").writeFileSync(${JSON.stringify(join(marker, "agent.pid"))}, String(process.pid)); setTimeout(() => require("fs").appendFileSync(${JSON.stringify(f)}, "late ${id} edit\\n"), ${Number(process.env.LEAVE_AGENT)}); setTimeout(() => {}, 30000)`], cwd: req.cwd }).catch(() => {});
          for (let i = 0; i < 200 && !existsSync(join(marker, "agent.pid")); i++) await new Promise((r) => setTimeout(r, 10));
        }
        process.kill(process.pid, "SIGKILL");
        await new Promise(() => {});
      }
      writeFileSync(f, `${lines.join("\n")}${lines.length ? "\n" : ""}${id} step\n`);
      return { text: `${id} wrote step ${turn}`, usage: { input: 100, output: 50 } };
    }
  };
}

const agents = [agent("aa"), agent("bb")];
const gw = await createGateway({
  adapters: agents, detect: false, cwd: dir,
  stateDir: join(dir, ".clibaton"), sharedStateDir: false,
  config: { targets: Object.fromEntries(agents.map((a) => [a.id, { adapter: a.id, provider: a.id }])) }
});
try {
  const wt = process.env.RELAY_ID ? { worktree: true, id: process.env.RELAY_ID, worktreeDir: process.env.WORKTREE_DIR, setup: "none" } : {};
  const r = await relay(gw, { verifyRequirements: false, cwd: dir, goal: "Write three steps.", verify: "node check.js", on: ["aa", "bb"], resume: flags.includes("--resume"), ...wt, out: { write() {} }, info: () => {} });
  process.stdout.write(JSON.stringify(r) + "\n");
  process.exitCode = r.status === "done" ? 0 : 1;
} finally { await gw.close(); }
