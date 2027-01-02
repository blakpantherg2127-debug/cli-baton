// The watcher knows that you are at work in any of the agents, so leftover usage isn't spent while you are (D-416).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchWalls } from "../src/watch.js";
import { addConversation } from "./fakes/agy-store.mjs";
import { geminiSession } from "./fakes/gemini-store.mjs";
import { addSession } from "./fakes/opencode-store.mjs";
import { piSession } from "./fakes/pi-store.mjs";

const until = async (ok, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await new Promise((r) => setTimeout(r, 30)); } return ok(); };

test("each time a session of yours goes on, in any agent; never for a program's, or cli-baton's own", async () => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "at-work-"))), dirs = Object.fromEntries(["agy", "gemini", "opencode", "pi", "robots"].map((d) => [d, join(home, d)])), seen = [], t = Date.now();
  for (const d of Object.values(dirs)) mkdirSync(d);
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_DATA_HOME: join(home, "data"), CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state") };
  for (const k of ["GEMINI_CLI_HOME", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"]) delete env[k];
  const own = "### System\nContinue the task.", add = {
    agy: (id, cwd, steps, program) => addConversation(home, { id, cwd, app: !program, steps }),
    gemini: (id, cwd, steps, program) => geminiSession(home, { id, cwd, opened: t - 20000, typed: !program, steps }),
    opencode: (id, cwd, steps, program) => addSession(home, { id, cwd, script: program, steps }),
    pi: (id, cwd, steps, program) => piSession(home, { id, cwd, opened: t - (program ? 200 : 20000), steps })
  };
  const times = () => Object.fromEntries(["agy", "gemini", "opencode", "pi"].map((a) => [a, seen.filter((x) => x.tool === a && x.cwd === dirs[a]).length]));
  const w = watchWalls({ env, events: false, pollMs: 40, agyMs: 0, onWall: () => assert.fail("no limit here"), onAtWork: (x) => seen.push(x), onError: (e) => assert.fail(e) });
  try {
    for (const a of Object.keys(add)) {
      add[a](`${a}-mine`, dirs[a], [{ at: t, asked: "Show the delivery date" }, { at: t + 1, said: "Looking." }]);
      add[a](`${a}-robot`, dirs.robots, [{ at: t, asked: "Translate this page" }, { at: t + 1, said: "Voilà." }], true);
      add[a](`${a}-ours`, dirs.robots, [{ at: t, asked: own }, { at: t + 1, said: "On it." }], true);
    }
    assert.ok(await until(() => Object.values(times()).every((n) => n > 0)), JSON.stringify(times()));
    await new Promise((r) => setTimeout(r, 400));
    const before = times();
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(times(), before, "nothing went on, so nothing is told");
    for (const a of Object.keys(add)) add[a](`${a}-mine`, dirs[a], [{ at: t + 60000, said: "Done." }]);
    assert.ok(await until(() => Object.entries(times()).every(([a, n]) => n > before[a])), JSON.stringify([before, times()]));
    assert.deepEqual(seen.filter((x) => x.cwd === dirs.robots), []);
  } finally { w.close(); }
});
