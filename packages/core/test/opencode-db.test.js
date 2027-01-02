import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportFileFromDb, exportFromDb, openCodeDbPath, openCodeDbSessions } from "../src/opencode-db.js";
import { fromOpenCodeExport } from "../src/agent-logs.js";
import { addSession } from "./fakes/opencode-store.mjs";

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
  const list = await openCodeDbSessions(project, env), link = join(mkdtempSync(join(tmpdir(), "oc-link-")), "by another name");
  symlinkSync(project, link, process.platform === "win32" ? "junction" : "dir");
  assert.deepEqual(await openCodeDbSessions(link, env), list, "one folder, whatever it is called");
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

test("its database is looked for where OpenCode keeps it: on Windows under USERPROFILE, whatever HOME says", () => {
  const at = join(".local", "share", "opencode", "opencode.db"), env = { HOME: "/home/a", USERPROFILE: "/users/b" };
  assert.equal(openCodeDbPath(env, "win32"), join("/users/b", at));
  assert.equal(openCodeDbPath(env, "linux"), join("/home/a", at));
  assert.equal(openCodeDbPath({ ...env, XDG_DATA_HOME: "/data" }, "win32"), join("/data", "opencode", "opencode.db"));
});

test("a session's copy is the newest one, and old copies don't pile up", async () => {
  const root = mkdtempSync(join(tmpdir(), "oc-copies-")), env = { XDG_DATA_HOME: join(root, "data"), CLI_BATON_STATE_DIR: join(root, "state") }, dir = join(root, "state", "work", "opencode");
  mkdirSync(dir, { recursive: true });
  for (const [name, days] of [["ses_old.json", 40], ["ses_lately.json", 2]]) { writeFileSync(join(dir, name), "{}"); const at = Date.now() / 1000 - days * 86400; utimesSync(join(dir, name), at, at); }
  addSession(root, { id: "ses_1", cwd: root, steps: [{ at: Date.now(), asked: "Hello" }] });
  assert.equal(await exportFileFromDb("ses_1", env), join(dir, "ses_1.json"));
  assert.deepEqual(readdirSync(dir).sort(), ["ses_1.json", "ses_lately.json"]);
});

test("the newest session of a folder is the one that last did something, not the one last asked something", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "oc-newest-"))), env = { XDG_DATA_HOME: join(root, "data") }, now = Date.now(), MIN = 60000;
  addSession(root, { id: "ses_long", cwd: root, steps: [{ at: now - 90 * MIN, asked: "The whole shop" }, { at: now - 5 * MIN, edited: join(root, "a.js") }] });
  addSession(root, { id: "ses_short", cwd: root, steps: [{ at: now - 30 * MIN, asked: "A question" }, { at: now - 29 * MIN, said: "An answer" }] });
  assert.deepEqual((await openCodeDbSessions(root, env)).map((s) => [s.id, now - s.mtime]), [["ses_long", 5 * MIN], ["ses_short", 29 * MIN]]);
});
