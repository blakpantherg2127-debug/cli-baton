// Real check of the session format: a real session -> export -> validate -> import elsewhere ->
// continue it (native resume should survive the round trip).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway } from "../src/index.js";
import { validateSession } from "../src/spec.js";

const mk = async (dir) => createGateway({ stateDir: dir, config: { targets: { "claude-haiku": { adapter: "claude", model: "haiku" } } } });
const a = await mk(mkdtempSync(join(tmpdir(), "clibaton-a-")));
await a.run("@claude-haiku", "Remember: the project codename is HERON and the deadline is March 3. Reply OK.", { sessionId: "fmt", timeoutMs: 180000 });
await a.run("@claude-haiku", "Also: we use Postgres 17. Reply OK.", { sessionId: "fmt", timeoutMs: 180000 });
const text = a.sessions.export("fmt");
const v = validateSession(text);
console.log(`export: ${v.records.length} records, valid=${v.ok}${v.errors.length ? " " + JSON.stringify(v.errors) : ""}, types=${[...new Set(v.records.map((r) => r.type))].join(",")}`);
await a.close();
const b = await mk(mkdtempSync(join(tmpdir(), "clibaton-b-")));
const imp = b.sessions.import(text, { id: "fmt-copy" });
console.log(`import: ${imp.id} (${imp.records} records)`);
const events = [];
b.on("attempt", (e) => events.push(e.native));
const r = await b.run("@claude-haiku", "What is the codename, the deadline and the database? One line.", { sessionId: "fmt-copy", timeoutMs: 180000 });
console.log(`continued on imported session: native=${events[0]} answer=${JSON.stringify(r.text.trim())}`);
await b.close();
