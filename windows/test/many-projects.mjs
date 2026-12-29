// Fills a cli-baton state folder with many projects and finished tasks, as a long-time user's would be: CI then
// times how fast the installed app opens with it. EXAMPLE data only: made-up goals in temporary folders.
//
// node many-projects.mjs <cli-baton core folder> <where the projects go> [projects=200] [tasks=1000]
// Uses CLI_BATON_STATE_DIR for the list of projects, as the app does.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [core, root, nArg = "200", tArg = "1000"] = process.argv.slice(2);
const { writeRelay } = await import(pathToFileURL(join(core, "src", "relay.js")).href);
const { registerRelay } = await import(pathToFileURL(join(core, "src", "supervise.js")).href);
const shared = process.env.CLI_BATON_STATE_DIR;
if (!shared) throw new Error("set CLI_BATON_STATE_DIR");
const N = Number(nArg), T = Number(tArg), H = 3600000, now = Date.now();
for (let p = 0; p < N; p++) {
  const dir = join(root, `project-${String(p).padStart(3, "0")}`);
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  const per = Math.floor(T / N) + (p < T % N ? 1 : 0);
  for (let i = 0; i < per; i++) {
    const id = `r${i}`, end = now - (p * per + i) * 20 * 60000;
    const turns = [0, 1, 2].map((k) => ({ target: k % 2 ? "codex" : "sonnet", at: end - (2 - k) * 10 * 60000 }));
    writeRelay({ stateDir: join(dir, ".clibaton") }, { version: 1, id, repo: dir, goal: `Example task ${i} in project ${p}`, branch: `baton/relay-${id}`, into: "main", status: "done", startedAt: end - H, endedAt: end, turns, verification: { ok: true, full: true, checks: [{ command: "npm test", ok: true }] } });
    registerRelay(shared, dir, { id });
  }
}
console.log(`${N} projects and ${T} finished tasks in ${root}`);
