import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCodeDbPath, openCodeDbSessions, exportFromDb } from "../src/opencode-db.js";
import { fromOpenCodeExport } from "../src/agent-logs.js";

/** An OpenCode Desktop database in the real tables' shape (columns cli-baton reads), with one session. */
async function desktopDb(project) {
  const data = mkdtempSync(join(tmpdir(), "oc-data-"));
  const env = { XDG_DATA_HOME: data };
  mkdirSync(join(data, "opencode"), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(openCodeDbPath(env));
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, parent_id TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);`);
  const t = 1797760800000;
  db.prepare("INSERT INTO session VALUES (?,?,?,?,?,NULL,NULL)").run("ses_one", project.replace(/\\/g, "/"), "Retry on 429", t, t + 60000);
  db.prepare("INSERT INTO session VALUES (?,?,?,?,?,NULL,NULL)").run("ses_elsewhere", "/somewhere/else", "Other", t, t + 90000);
  // A helper agent's session is newer than the one it works for, and is not the one to continue.
  db.prepare("INSERT INTO session VALUES (?,?,?,?,?,NULL,?)").run("ses_helper", project.replace(/\\/g, "/"), "Digest docs (@explore subagent)", t, t + 95000, "ses_one");
  const msg = (id, n, d) => db.prepare("INSERT INTO message VALUES (?,?,?,?,?)").run(id, "ses_one", t + n, t + n, JSON.stringify(d));
  const part = (id, m, n, d) => db.prepare("INSERT INTO part VALUES (?,?,?,?,?,?)").run(id, m, "ses_one", t + n, t + n, JSON.stringify(d));
  msg("m1", 1, { role: "user", time: { created: t + 1 } });
  part("p1", "m1", 1, { type: "text", text: "Make fetchJson retry twice on a 429." });
  msg("m2", 2, { role: "assistant", modelID: "big-pickle", providerID: "opencode", time: { created: t + 2 } });
  part("p2", "m2", 2, { type: "step-start" });
  part("p3", "m2", 3, { type: "reasoning", text: "thinking" });
  part("p4", "m2", 4, { type: "tool", tool: "bash", state: { status: "completed", input: { command: "npm test" }, output: "ok" } });
  part("p5", "m2", 5, { type: "text", text: "Added the retry; npm test passes." });
  db.close();
  return env;
}

test("OpenCode Desktop: its sessions for a folder are found in its database and read like an export (D-183)", async () => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "oc-proj-")));
  const env = await desktopDb(project);
  const list = await openCodeDbSessions(project, env);
  assert.deepEqual(list.map((s) => s.id), ["ses_one"], "only this folder's");
  const ex = await exportFromDb("ses_one", env);
  assert.equal(ex.info.location.directory, project.replace(/\\/g, "/"));
  const recs = fromOpenCodeExport(JSON.stringify(ex));
  const turns = recs.filter((r) => r.type === "turn");
  assert.deepEqual(turns.map((r) => [r.role, r.text]), [["user", "Make fetchJson retry twice on a 429."], ["assistant", "Added the retry; npm test passes."]]);
  assert.deepEqual(recs.filter((r) => r.type === "command").map((r) => r.command), ["npm test"]);
  assert.equal(turns[1].actor.model, "opencode/big-pickle");
  // No database: no sessions, no error.
  assert.deepEqual(await openCodeDbSessions(project, { XDG_DATA_HOME: mkdtempSync(join(tmpdir(), "oc-none-")) }), []);
});
