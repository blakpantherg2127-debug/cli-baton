// What a session leaves next to its words, passed on to the next agent (D-304, D-305).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createGateway } from "../src/index.js";
import { pickUp } from "../src/continue.js";
import { claudeSlug } from "../src/locate.js";
import { claudeNotes, isTempPath, passedOnText } from "../src/pass-on.js";
import { fromClaudeCode, fromCodexRollout, PICTURE_ONLY } from "../src/spec.js";
import { setUserSetting } from "../src/settings.js";
import { ask } from "../src/certify.js";
import { runProcess } from "../src/process.js";
import { newLedger } from "../src/requirements.js";
import claude from "../src/adapters/claude.js";
import codex from "../src/adapters/codex.js";

// Two 1×1 pictures.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const GIF = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const SID = "11111111-2222-4333-8444-555555555555";
const image = (data = PNG, media_type = "image/png") => ({ type: "image", source: { type: "base64", media_type, data } });
const say = (text) => ({ type: "text", text });

/** A home of its own with one project and one Claude Code or Codex session in it. */
function place(work = "work") {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "pass-on-"))), cwd = join(home, "shop"), scratch = join(home, work, "Temp", "scratchpad");
  mkdirSync(cwd); mkdirSync(scratch, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), CLI_BATON_STATE_DIR: join(home, "state"), CLI_BATON_CONFIG_DIR: join(home, "config") };
  delete env.CLI_BATON_PASS_ON;
  const logs = join(home, ".claude", "projects", claudeSlug(cwd)), log = join(logs, `${SID}.jsonl`);
  mkdirSync(logs, { recursive: true });
  let n = 0;
  const lines = [], t0 = Date.now() - 3600000;
  const rec = (o) => { n++; lines.push(JSON.stringify({ parentUuid: null, isSidechain: false, uuid: `u-${n}`, timestamp: new Date(t0 + n * 1000).toISOString(), sessionId: SID, cwd, version: "2.1.0", ...o })); writeFileSync(log, `${lines.join("\n")}\n`); };
  return { home, cwd, scratch, env, log, notes: join(logs, "memory"),
    user: (...content) => rec({ type: "user", message: { role: "user", content } }),
    agent: (...content) => rec({ type: "assistant", message: { role: "assistant", model: "claude-opus-5-6", content } }),
    tool: (name, input) => { rec({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `t${n}`, name, input }] } }); rec({ type: "user", toolUseResult: {}, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${n - 1}`, content: "ok" }] } }); },
    rec };
}
async function handedOver(p, { from = "claude", to = "codex" } = {}) {
  const gw = await createGateway({ cwd: p.cwd, env: p.env, stateDir: ".clibaton" });
  try {
    const r = await pickUp(gw, { cwd: p.cwd, from, env: p.env });
    const h = await gw.sessions.handoff(r.id, { cwd: p.cwd, tool: to });
    return { ...r, text: h.text, sections: h.sections, gw };
  } finally { await gw.close?.(); }
}
const copyIn = (p, text, name) => {
  const dir = /^Copies are in (\.clibaton\/passed-on\/\S+)\/$/m.exec(text)?.[1], file = [...text.matchAll(/(?:files\/[^,\n]+?|picture-\w+\.\w+)(?=,| \(from|$)/gm)].map((m) => m[0]).find((x) => x.endsWith(name));
  assert.ok(dir && file, `${name} is named in:\n${text}`);
  return join(p.cwd, dir, file);
};

test("a picture sent with the request goes along, inside the project, and the next agent is told to look", async () => {
  const p = place();
  p.user(say("Make the shop page look like this picture."), image());
  p.agent(say("I'll start with the header."));
  const r = await handedOver(p);
  assert.match(r.text, /latest request came with this picture\. Look at it before you start:/);
  assert.match(r.text, /sent with: "Make the shop page look like this picture\."/);
  assert.deepEqual(readFileSync(copyIn(p, r.text, "picture-1.png")), Buffer.from(PNG, "base64"));
  assert.match(r.message, /Passing on 1 picture with it/);
  assert.equal(readFileSync(join(p.cwd, ".clibaton", ".gitignore"), "utf8").trim().endsWith("*"), true, "git never sees the copies");
});

test("a message that is only a picture is a turn, belongs to the words around it, and is never the request", async () => {
  const p = place();
  p.user(image());
  p.user(say("Make the shop page look like that."));
  p.agent(say("Done with the header."));
  p.user(image(GIF, "image/gif"));
  const r = await handedOver(p);
  assert.equal(r.sections.goal, "Make the shop page look like that.");
  assert.equal(r.session.turns.filter((t) => t.text === PICTURE_ONLY).length, 2);
  assert.match(r.text, /picture-1\.png, sent with: "Make the shop page look like that\."/);
  assert.match(r.text, /came with this picture[^\n]*\n- [^\n]*picture-2\.gif, sent without words/);
  assert.equal(fromClaudeCode(readFileSync(p.log, "utf8"))[0].ended, "asked", "it waits for an answer");
  assert.doesNotMatch(r.sections.latest ?? "", /picture, sent/);
});

test("the same picture twice is passed on once, and no more than eight, the latest request's among them", async () => {
  const p = place(), pic = (i) => image(Buffer.concat([Buffer.from(PNG, "base64"), Buffer.from([i])]).toString("base64"));
  p.user(say("Start with this one here."), pic(0)); p.agent(say("ok"));
  for (let i = 1; i < 12; i++) { p.user(say(`Now look at number ${i} please.`), pic(i), pic(i)); p.agent(say("ok")); }
  const r = await handedOver(p), names = [...r.text.matchAll(/picture-(\d+)\.png/g)].map((m) => Number(m[1]));
  assert.equal(names.length, 8);
  assert.equal(names[0], 23, "the latest first");
  assert.ok(names.includes(1), "the first request's too");
});

test("the agent's temp files go along: from disk, or from the log once they are gone", async () => {
  const p = place(), plan = join(p.scratch, "layout-plan.md"), gone = join(p.scratch, "gone.md"), shell = join(p.scratch, "made-by-shell.py");
  p.user(say("Build the shop page now."));
  writeFileSync(plan, "three columns, wider"); writeFileSync(shell, "print(1)");
  p.tool("Write", { file_path: plan, content: "three columns" });
  p.tool("Write", { file_path: gone, content: "first draft\nprices in dollars" });
  p.tool("Edit", { file_path: gone, old_string: "dollars", new_string: "euros $& $1" });
  p.tool("Write", { file_path: join(p.cwd, "index.html"), content: "<h1>" });
  p.tool("Bash", { command: `python "${shell}"` });
  const r = await handedOver(p);
  assert.equal(readFileSync(copyIn(p, r.text, "layout-plan.md"), "utf8"), "three columns, wider", "as it is on disk now");
  assert.equal(readFileSync(copyIn(p, r.text, "gone.md"), "utf8"), "first draft\nprices in euros $& $1", "put together from the log");
  assert.equal(readFileSync(copyIn(p, r.text, "made-by-shell.py"), "utf8"), "print(1)");
  assert.doesNotMatch(r.text, /files\/index\.html/, "the project's own files are already there");
  // Picked up again after the temp folder was cleaned: the copy made earlier stays.
  rmSync(p.scratch, { recursive: true });
  const again = await handedOver(p);
  assert.equal(readFileSync(copyIn(p, again.text, "made-by-shell.py"), "utf8"), "print(1)");
  assert.equal(readdirSync(dirname(copyIn(p, again.text, "gone.md"))).length, 3, "no second copies");
});

test("the scratch folder is known from a command alone: with a space in its path, or without quotes", async () => {
  for (const [work, command] of [["Ann Lee", (f) => `python "${f}"`], ["Ann Lee", (f) => `python '${f.replace(/\\/g, "/")}' --fast`], ["Ann's work", (f) => `python "${f}"`], ["work", (f) => `python ${f}`]]) {
    const p = place(work), shell = join(p.scratch, "made-by-shell.py");
    writeFileSync(shell, "print(1)");
    p.user(say("Build the shop page now.")); p.tool("Bash", { command: command(shell) });
    const r = await handedOver(p);
    assert.equal(readFileSync(copyIn(p, r.text, "made-by-shell.py"), "utf8"), "print(1)", command(shell));
  }
});

test("keys stay behind: files named for them, and values in the others; so do binaries, big and older files", async () => {
  const p = place(), key = `ghp_${"a1B2".repeat(9)}`;
  const f = (name, body) => { writeFileSync(join(p.scratch, name), body); return join(p.scratch, name); };
  p.user(say("Build the shop page now."));
  p.tool("Write", { file_path: f("run.sh", `curl -H "x: ${key}"`), content: "x" });
  p.tool("Write", { file_path: join(p.scratch, "logged.sh"), content: `TOKEN_X=${key}` });
  f(".env", "A=1"); f("credentials.json", "{}"); f("server.pem", "x"); f("out.log", "noise"); f("data.bin", Buffer.from([1, 0, 2])); f("huge.txt", "x".repeat(300000)); f("old.txt", "old");
  utimesSync(join(p.scratch, "old.txt"), new Date(Date.now() - 9e8), new Date(Date.now() - 9e8));
  const r = await handedOver(p), dir = dirname(copyIn(p, r.text, "run.sh"));
  assert.deepEqual(readdirSync(dir).sort(), ["logged.sh", "run.sh"]);
  for (const n of readdirSync(dir)) assert.match(readFileSync(join(dir, n), "utf8"), /<redacted>/);
  assert.equal(r.text.includes(key), false);
});

test("Claude's notes about the project go to another agent, without those about the person, and not back to Claude", async () => {
  const p = place();
  mkdirSync(p.notes);
  const note = (name, type, body) => writeFileSync(join(p.notes, name), `---\nname: ${name}\ndescription: about ${name}\nmetadata:\n  type: ${type}\n---\n\n${body}\n`);
  note("prices.md", "feedback", "Prices are in euros."); note("me.md", "user", "The user is a nurse.");
  writeFileSync(join(p.notes, "MEMORY.md"), "# Memory\n- [Prices](prices.md): euros, never dollars\n- [Who](me.md): a nurse\n- [Old](deleted.md): gone\n");
  p.user(say("Build the shop page now."));
  const r = await handedOver(p);
  assert.match(r.text, /Notes Claude Code keeps about this project[^\n]*\n- \[Prices\]\(prices\.md\): euros, never dollars/);
  assert.doesNotMatch(r.text, /nurse|deleted\.md/);
  assert.match(r.message, /1 project note/);
  const dir = join(p.cwd, ".clibaton", "passed-on", r.id);
  const notes = join(dir, readdirSync(dir)[0], "notes");
  assert.deepEqual(readdirSync(notes).sort(), ["MEMORY.md", "prices.md"]);
  assert.doesNotMatch((await handedOver(p, { to: "claude" })).text, /Notes Claude Code keeps/, "it reads its own");
  // Without an index the notes describe themselves; a note taken away since is taken away here too.
  rmSync(join(p.notes, "MEMORY.md")); note("tests.md", "project", "Run npm test."); rmSync(join(p.notes, "prices.md"));
  const later = await handedOver(p);
  assert.match(later.text, /- \[tests\.md\]\(tests\.md\): about tests\.md/);
  assert.deepEqual(readdirSync(notes).sort(), ["MEMORY.md", "tests.md"]);
});

test("the setting: files leaves the notes out, off passes on only the words, also of an earlier pickup", async () => {
  const p = place();
  mkdirSync(p.notes); writeFileSync(join(p.notes, "a.md"), "Use tabs.");
  p.user(say("Make it look like this one."), image());
  assert.match((await handedOver(p)).text, /a\.md/);
  setUserSetting("pass-on", "files", p.env);
  const files = await handedOver(p);
  assert.match(files.text, /picture-1\.png/); assert.doesNotMatch(files.text, /a\.md/); assert.doesNotMatch(files.message, /note/);
  setUserSetting("pass-on", "off", p.env);
  const off = await handedOver(p);
  assert.doesNotMatch(off.text, /passed-on|Passed on/); assert.doesNotMatch(off.message, /Passing on/);
  // A project's file may only make it stricter.
  setUserSetting("pass-on", "files", p.env);
  writeFileSync(join(p.cwd, "clibaton.config.json"), JSON.stringify({ "pass-on": "all" }));
  assert.doesNotMatch((await handedOver(p)).text, /a\.md/);
});

test("Codex: pictures in its log, files attached in its app, and temp files it patched", async () => {
  const p = place(), day = join(p.home, ".codex", "sessions", "2026", "12", "28"), id = "01a2bf2c-2d6c-7ec3-8a18-44447601259f";
  mkdirSync(day, { recursive: true });
  const pasted = join(p.home, "pasted.txt"), plan = join(p.scratch, "plan.md");
  writeFileSync(pasted, "the price list"); writeFileSync(plan, "two columns");
  const now = Date.now(), row = (n, type, payload) => JSON.stringify({ timestamp: new Date(now - 60000 + n * 1000).toISOString(), ordinal: n, type, payload });
  const msg = (n, role, ...content) => row(n, "response_item", { type: "message", role, content });
  writeFileSync(join(day, `rollout-2026-12-28T18-21-13-${id}.jsonl`), [
    row(0, "session_meta", { id, cwd: p.cwd, timestamp: new Date(now - 60000).toISOString(), cli_version: "0.180.0" }),
    msg(1, "user", { type: "input_text", text: '<image name=[Image #1] path="design.png">' }, { type: "input_image", image_url: `data:image/png;base64,${PNG}` }, { type: "input_text", text: "</image>" }, { type: "input_text", text: "Make the page look like this." }),
    row(2, "response_item", { type: "custom_tool_call", name: "apply_patch", call_id: "c", input: `*** Begin Patch\n*** Add File: ${plan}\n+two columns\n*** End Patch` }),
    msg(3, "assistant", { type: "output_text", text: "Working on it." }),
    msg(4, "user", { type: "input_text", text: `# Files mentioned by the user:\n\n## pasted.txt: ${pasted}\n\n## My request for Codex:\nUse these prices for the page.\n` })
  ].join("\n") + "\n");
  const r = await handedOver(p, { from: "codex", to: "claude" });
  assert.equal(r.sections.goal, "Make the page look like this.", "without Codex's own tags");
  assert.equal(r.sections.latest, "Use these prices for the page.");
  assert.match(r.text, /Pictures the user sent in this session[^\n]*\n- [^\n]*picture-1\.png, sent with: "Make the page look like this\."/);
  assert.equal(readFileSync(copyIn(p, r.text, "pasted.txt"), "utf8"), "the price list");
  assert.match(r.text, /Files the user attached: files\/pasted\.txt/);
  assert.equal(readFileSync(copyIn(p, r.text, "plan.md"), "utf8"), "two columns");
  const only = fromCodexRollout([msg(1, "user", { type: "input_image", image_url: `data:image/png;base64,${PNG}` })].join("\n"));
  assert.equal(only.find((x) => x.type === "turn").text, PICTURE_ONLY);
});

test("a session with nothing besides its words is handed over as before, and a deleted one takes its copies along", async () => {
  const p = place();
  p.user(say("Build the shop page now."));
  const r = await handedOver(p);
  assert.doesNotMatch(r.text, /Passed on/); assert.doesNotMatch(r.message, /Passing on/);
  assert.equal(existsSync(join(p.cwd, ".clibaton", "passed-on")), false);
  p.agent(say("ok")); p.user(say("Like this one please."), image());
  const later = await handedOver(p);
  assert.match(later.text, /picture-1\.png/, "sent after the first pickup");
  assert.ok(statSync(join(p.cwd, ".clibaton", "passed-on", r.id)).isDirectory());
  later.gw.sessions.delete(r.id);
  assert.equal(existsSync(join(p.cwd, ".clibaton", "passed-on", r.id)), false);
  assert.equal(passedOnText(later.gw, r.id), "");
});

test("which paths are an agent's own scratch space", () => {
  for (const x of ["C:\\Users\\a\\AppData\\Local\\Temp\\claude\\x\\scratchpad\\a.md", "/tmp/a.md", "/home/a/.claude/plans/quiet-fox.md", "/x/tmp/a"]) assert.equal(isTempPath(x), true, x);
  for (const x of ["C:\\shop\\template\\a.md", "/home/a/shop/temporary.md", "/home/a/.claude/settings.json", "/home/a/.claude/projects/x/memory/a.md"]) assert.equal(isTempPath(x), false, x);
});

test("the checker gets the pictures, or is told it can't see them, and never asks for them in the project", async () => {
  const p = place();
  p.user(say("Make the shop page look like this picture."), image());
  p.tool("Write", { file_path: join(p.scratch, "products.md"), content: "- Teapot, 340" });
  p.tool("Write", { file_path: join(p.scratch, "big.txt"), content: "x".repeat(50000) });
  p.tool("Write", { file_path: join(p.scratch, "look.py"), content: "print('script')" });
  mkdirSync(p.notes); writeFileSync(join(p.notes, "MEMORY.md"), "- prices in euros\n");
  const { id } = await handedOver(p);
  const asked = async (images) => {
    let got = null; const said = [];
    const gw = { env: p.env, stateDir: join(p.cwd, ".clibaton"), caps: () => ({ images }), config: { targets: { c: { adapter: "x" } } }, run: async (m, prompt, o) => { got = { prompt, ...o }; return { data: { requirements: [] } }; } };
    const st = { sessionId: id, ledger: newLedger("Make the shop page look like this picture."), learn: false };
    await ask(gw, st, { cwd: p.cwd }, (s) => said.push(s), "c", { review: false, tree: "t", mat: {}, deps: {} });
    return { ...got, said: said.join("\n") };
  };
  const sees = await asked(true);
  assert.deepEqual(sees.images.map((f) => readFileSync(f).length), [Buffer.from(PNG, "base64").length]);
  assert.match(sees.prompt, /## Pictures the user sent\n[^\n]*attached[^\n]*\n- picture-1\.png, sent with: "Make the shop page look like this picture\."/);
  // Seen for real: right prices, which only the agents had read, were sent back as made up.
  assert.match(sees.prompt, /What the agents had besides the request[\s\S]*### products\.md\n- Teapot, 340[\s\S]*### Notes about this project\n- prices in euros/);
  assert.doesNotMatch(sees.prompt, /print\('script'\)/); assert.match(sees.prompt, /\(cut here\)/); assert.ok(sees.prompt.length < 20000);
  const blind = await asked(false);
  assert.equal(blind.images, undefined);
  assert.match(blind.prompt, /can't see/); assert.match(blind.said, /can't see pictures/);
  for (const x of [sees, blind]) assert.match(x.prompt, /Never ask for a picture to be added to the project/);
});

test("Claude Code and Codex get a picture with a prompt the way each takes it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pass-on-ad-")), pic = join(dir, "a, b.png");
  writeFileSync(pic, Buffer.from(PNG, "base64"));
  let c;
  const ctx = { env: { ...process.env, ANTHROPIC_API_KEY: "", CODEX_API_KEY: "" }, workDir: dir, now: Date.now, log: { warn() {} }, tmpDir: async () => mkdtempSync(join(dir, "t-")), spawn: async (o) => { c = o; return { code: 0, stderr: "", stdout: o.bin === "claude-x" ? '{"type":"result","result":"ok"}\n' : '{"type":"thread.started","thread_id":"t"}\n{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n' }; } };
  assert.deepEqual([claude, codex].map((x) => x.capabilities({ model: "m" }).images), [true, true]);
  assert.equal(codex.capabilities({ driver: "app-server" }).images, false);
  await claude.invoke({ target: { bin: "claude-x", driver: "stream-json" }, mode: "completion", prompt: "Look.", images: [pic] }, ctx);
  assert.equal(c.args[c.args.indexOf("--input-format") + 1], "stream-json");
  assert.deepEqual(JSON.parse(c.stdin).message.content, [image(), { type: "text", text: "Look." }]);
  await claude.invoke({ target: { bin: "claude-x", driver: "stream-json" }, mode: "completion", prompt: "Look." }, ctx);
  assert.equal(c.stdin, "Look."); assert.equal(c.args.includes("--input-format"), false, "without one, as before");
  await codex.invoke({ target: { bin: "codex-x" }, mode: "completion", prompt: "Look.", images: [pic] }, ctx);
  const given = c.args.filter((a) => a.startsWith("--image=")).map((a) => a.slice(8));
  assert.equal(given.length, 1); assert.doesNotMatch(given[0].slice(dir.length), /,/, "Codex splits a list at commas");
  assert.deepEqual(readFileSync(given[0]), readFileSync(pic)); assert.equal(c.args.at(-1), "-");
});

test("copies of a session picked up more than 30 days ago go at a later pickup, newer ones stay", async () => {
  const p = place(), root = join(p.cwd, ".clibaton", "passed-on"), ago = (d) => new Date(Date.now() - d * 86400000);
  for (const [id, d] of [["claude-old", 31], ["claude-new", 29]]) { const dir = join(root, id, "claude-x"); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "index.json"), JSON.stringify({ version: 1, tool: "claude", at: ago(d).toISOString() })); utimesSync(join(root, id), ago(d), ago(d)); }
  p.user(say("Like this one please."), image());
  const r = await handedOver(p);
  assert.deepEqual(readdirSync(root).sort(), [r.id, "claude-new"].sort());
});

test("a session in a git worktree or a subfolder gets the notes Claude Code keeps under the main project", async () => {
  const git = async (cwd, ...args) => { const r = await runProcess({ bin: "git", args: ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], cwd, timeoutMs: 30000 }); assert.equal(r.code, 0, r.stderr); };
  const p = place(), main = join(p.home, "main"), sub = join(main, "packages", "web");
  mkdirSync(sub, { recursive: true }); rmSync(p.cwd, { recursive: true });
  await git(main, "init", "-q"); await git(main, "commit", "-q", "--allow-empty", "-m", "start"); await git(main, "worktree", "add", "-q", p.cwd);
  const notes = join(p.home, ".claude", "projects", claudeSlug(main), "memory");
  mkdirSync(notes, { recursive: true }); writeFileSync(join(notes, "MEMORY.md"), "- prices in euros\n");
  mkdirSync(p.notes); // Claude Code leaves an empty one
  p.user(say("Finish the shop page."));
  assert.deepEqual(claudeNotes(p.log, { cwd: p.cwd }).index, ["- prices in euros"]);
  assert.deepEqual(claudeNotes(p.log, { cwd: sub }).index, ["- prices in euros"]);
  assert.deepEqual(claudeNotes(p.log, { cwd: p.cwd, off: [main] }).index, [], "a folder cli-baton stays out of");
  assert.deepEqual(claudeNotes(p.log, { cwd: p.home }).index, [], "no repository there");
  const { text } = await handedOver(p); assert.match(text, /prices in euros/);
  writeFileSync(join(p.notes, "MEMORY.md"), "- its own\n");
  assert.deepEqual(claudeNotes(p.log, { cwd: p.cwd }).index, ["- its own"]);
});
