import { test } from "node:test";
import assert from "node:assert/strict";
import { Session, SessionStore } from "../src/sessions.js";
import { buildSkeleton, renderHandoff, mergeHandoff, handoffVariants, isConcrete, anchors, splitSentences } from "../src/handoff.js";
import { createRedactor } from "../src/redact.js";
import { mkdtempSync, appendFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const session = (turns, notes = []) => { const s = new Session("t"); for (const [role, text] of turns) s.apply({ type: "turn", role, text, ...(role === "assistant" ? { target: "x" } : {}) }); for (const n of notes) s.apply({ type: "note", pinned: true, ...n }); return s; };

test("skeleton: decisions, facts, supersession, files, next", () => {
  const s = session([
    ["user", "Migrate the orders DB. The database is Postgres 16. Deadline is March 3."],
    ["assistant", "Noted. Monitoring needs to be in place before the change. I updated migrations/007.sql already."],
    ["user", "We decided to use logical replication. Downtime must stay under 5 minutes."],
    ["assistant", "Sounds good. Next step: write the cutover runbook."],
    ["user", "Actually, the database target is Postgres 17."]
  ]);
  const sk = buildSkeleton(s);
  const all = JSON.stringify(sk);
  assert.match(all, /Postgres 17/);
  assert.doesNotMatch(sk.facts.join(" "), /Postgres 16/, "superseded fact removed");
  assert.ok(sk.decisions.some((d) => /logical replication/.test(d)));
  assert.ok(sk.facts.some((f) => /5 minutes/.test(f)));
  assert.ok(!all.includes("Monitoring needs"), "generic assistant advice is not a fact");
  assert.ok(sk.files.includes("migrations/007.sql"));
  assert.match(sk.next, /cutover runbook/);
  assert.ok(sk.done.some((d) => /migrations\/007\.sql/.test(d)));
  const text = renderHandoff(sk, { from: "claude", turns: 5 });
  assert.match(text, /^## Session handoff/);
  assert.match(text, /Goal: Migrate the orders DB/);
});

test("cue words never anchor topics (two unrelated corrections both survive)", () => {
  const sk = buildSkeleton(session([
    ["user", "The deadline is March 10. We use pg_dump."],
    ["user", "Scratch that, the deadline is March 3."],
    ["user", "Scratch that, we will migrate with dual writes."]
  ]));
  const t = JSON.stringify(sk);
  assert.match(t, /March 3/);
  assert.match(t, /dual writes/);
  assert.ok(!anchors("Scratch that, actually change of plan").size);
});

test("notes are verbatim and pinned; merge only adds", () => {
  const sk = buildSkeleton(session([["user", "Hello there."]], [{ kind: "decision", text: "Never touch billing" }, { kind: "next", text: "Ship v2" }, { kind: "goal", text: "Ship the importer" }]));
  assert.ok(sk.decisions.includes("Never touch billing"));
  assert.equal(sk.next, "Ship v2");
  assert.equal(sk.goal, "Ship the importer");
  const m = mergeHandoff(sk, { decisions: ["Use Rust"], facts: ["Max 2 GB"], summary: "We talked.", next: "Write tests", goal: "ignored" });
  assert.ok(m.decisions.includes("Never touch billing") && m.decisions.includes("Use Rust"));
  assert.equal(m.goal, "Ship the importer");
  assert.equal(mergeHandoff(sk, null), sk);
  const v = handoffVariants(m, { from: "x" });
  assert.ok(v.length >= 3 && v.every((x, i) => i === 0 || x.length <= v[i - 1].length + 1));
});

test("isConcrete and sentence splitting", () => {
  assert.ok(isConcrete("Priya owns the runbook."));
  assert.ok(isConcrete("We use `pnpm`."));
  assert.ok(isConcrete("Store it in src/a.ts"));
  assert.ok(!isConcrete("Monitoring needs to be in place before the change."));
  assert.deepEqual(splitSentences("- one item\n2. Two. Three!"), ["one item", "Two.", "Three!"]);
});

test("session store: JSONL, torn last line tolerated, corrupt middle line reported, redaction", () => {
  const dir = mkdtempSync(join(tmpdir(), "cligw-ss-"));
  const secret = ["sk", "abcdefghijklmnopqrstuvwx9999"].join("-");
  const st = new SessionStore({ dir, redact: createRedactor({}) });
  st.append("a", { type: "turn", role: "user", text: `key ${secret}` }, { type: "turn", role: "assistant", text: "ok", target: "x" });
  appendFileSync(join(dir, "sessions", "a.jsonl"), '{"type":"turn","ro');
  const s = st.load("a");
  assert.equal(s.turns.length, 2);
  assert.ok(!s.turns[0].text.includes(secret));
  assert.equal(s.lastTarget, "x");
  appendFileSync(join(dir, "sessions", "a.jsonl"), '\n{"type":"turn","role":"user","text":"later"}\n{"type":"turn","role":"user","text":"last"}\n');
  assert.throws(() => st.load("a"), (e) => e.code === "SESSION_CORRUPT");
  assert.equal(st.delete("a"), true);
  assert.equal(st.delete("a"), false);
  assert.deepEqual(readdirSync(join(dir, "sessions")), []);
  const mem = new SessionStore({ dir: null, redact: (x) => x });
  mem.append("m", { type: "turn", role: "user", text: "hi" });
  assert.deepEqual(mem.list(), [{ id: "m", turns: 1 }]);
  assert.equal(mem.exists("m"), true);
});

test("supersession needs the same topic: units, one generic shared word and clause-initial capitals don't count", () => {
  const facts = (turns) => buildSkeleton(session(turns)).facts.concat(buildSkeleton(session(turns)).decisions).join(" | ");
  // Units are magnitudes, not topics.
  let f = facts([["user", "Help with the project."], ["assistant", "Sure."], ["user", "Statement files are up to 800 MB."], ["assistant", "Ok."], ["user", "Update: Use a 1 MB read buffer instead."]]);
  assert.match(f, /800 MB/);
  // One shared word that leaves the older subject out is a different topic.
  f = facts([["user", "Help with the project."], ["assistant", "Sure."], ["user", "The savings target is $18,000 per month."], ["assistant", "Ok."], ["user", "Actually, change of plan: first savings must show up by the May invoice."]]);
  assert.match(f, /\$18,000/);
  f = facts([["user", "Help with the project."], ["assistant", "Sure."], ["user", "Errors follow JSON:API error objects."], ["assistant", "Ok."], ["user", "Update: The API base path is /public/v1 instead."]]);
  assert.match(f, /JSON:API/);
  // "We" after "Update:" starts a clause; it is not a name shared with other "we" sentences.
  assert.ok(!anchors("Update: We settled on a learning rate of 1e-3 instead.").has("we"));
});

test("a correction that covers the older fact's whole subject still supersedes it", () => {
  const sk = buildSkeleton(session([["user", "Help with the project."], ["assistant", "Sure."], ["user", "The offsite is in Porto."], ["assistant", "Ok."], ["user", "Update: The offsite moves to Lisbon instead."]]));
  const all = [...sk.facts, ...sk.decisions].join(" | ");
  assert.match(all, /Lisbon/);
  assert.doesNotMatch(all, /Porto/);
  const buf = buildSkeleton(session([["user", "Help with the project."], ["assistant", "Sure."], ["user", "Use a 256 KB read buffer."], ["assistant", "Ok."], ["user", "Update: Use a 1 MB read buffer instead."]]));
  assert.doesNotMatch([...buf.facts, ...buf.decisions].join(" | "), /256 KB/);
});

test("'requires' states a constraint, so a plain requirement sentence is kept as a fact", () => {
  const sk = buildSkeleton(session([["user", "Help with the project."], ["assistant", "Sure."], ["user", "The style guide requires second person and present tense."], ["assistant", "Ok."]]));
  assert.match(sk.facts.join(" | "), /second person/);
});

test("handoff summary of a long instruction turn: spec kept whole, code and step orders left out", () => {
  const spec = "Record answers in findings.json with these keys: (q1) longest: which incident lasted longest; (q2) detectedByCustomers: dates (YYYY-MM-DD, sorted) of incidents that customers detected rather than an alert; (q3) busiestOwner: the person who owns the most follow-ups; (q4) severeMinutes: total minutes of SEV-1 plus SEV-2 incidents, as a number; (q5) loginRootCause: the root cause of the login incident.";
  const sk = buildSkeleton(session([
    ["user", "Help with the incident review."], ["assistant", "Sure."],
    ["user", `${spec} Do q1 and q2 now.`],
    ["assistant", "Created findings.json:\n\n```json\n{\n  \"longest\": \"2026-04-30\",\n  \"detectedByCustomers\": [\"2026-01-08\"]\n}\n```\n\nThe email incident ran 5h40m, the longest."],
    ["user", "Now do q3."]
  ]));
  const all = [...sk.decisions, ...sk.facts];
  assert.ok(all.some((x) => x.includes("(q5) loginRootCause")), "the whole key list survives");
  assert.ok(!all.some((x) => /"longest":/.test(x)), "lines inside a code block are not facts");
  assert.ok(!all.some((x) => /^(Do q1 and q2 now|Now do q3)\.$/.test(x)), "step orders are not standing facts");
  assert.ok(sk.facts.some((x) => x.includes("5h40m")));
});

test("markdown in agent transcripts: headings are not facts, bold markers are dropped", () => {
  const ss = splitSentences("## The problem nobody has solved\n**Portable sessions.** The gateway keeps one copy of every conversation.\n- **Windows-only code.** `taskkill` assumes Windows.");
  assert.ok(!ss.some((x) => x.includes("##") || x.includes("**")));
  assert.ok(ss.includes("Portable sessions.") && ss.includes("The gateway keeps one copy of every conversation."));
  assert.ok(ss.some((x) => x.includes("`taskkill` assumes Windows")));
});

test("the handoff carries the user's latest real request, not only the first message's goal", () => {
  const sk = buildSkeleton(session([
    ["user", "Read TASK.md. Do steps 1 and 2, then stop and summarize."], ["assistant", "Done with 1 and 2."],
    ["user", "Do the remaining steps in TASK.md."], ["assistant", "Working on it."],
    ["user", "Continue."]
  ]));
  assert.match(sk.goal, /steps 1 and 2/);
  assert.equal(sk.latest, "Do the remaining steps in TASK.md.", "bare step orders are skipped");
  assert.match(renderHandoff(sk, { from: "claude" }), /Latest request from the user: Do the remaining steps/);
  const v = handoffVariants(sk, { from: "claude" });
  assert.ok(v[0].includes("Latest request") && v[1].includes("Latest request"), "kept in the larger compact variants");
  assert.ok(!v.at(-1).includes("Latest request"), "the tightest variant spends its room on facts");
  assert.equal(buildSkeleton(session([["user", "Only one message."], ["assistant", "ok"]])).latest, null);
});

test("assistant offers, lead-ins and fragments are not decisions or facts (seen in real logs)", () => {
  const sk = buildSkeleton(session([
    ["user", "Build the CSV importer. Rows must be UTF-8."],
    ["assistant", "If you'd like me to count the CLI bookkeeping as acceptable instead, tell me. Choose option `1`. Housekeeping. And the Vercel Marketplace names you actually got:\n- Upstash for Redis\nWe switched to Postgres 17 instead of MySQL. Merged #12."],
    ["user", "Should I keep `mode=strict`? Use tabs instead of commas."]
  ]));
  const all = [...sk.decisions, ...sk.facts].join("\n");
  assert.doesNotMatch(all, /If you'd like|Housekeeping|names you actually got/);
  assert.match(all, /Postgres 17 instead of MySQL/, "a concrete assistant decision still counts");
  assert.match(all, /Rows must be UTF-8/);
  assert.match(all, /tabs instead of commas/, "the user's own sentences are never filtered");
  assert.ok(sk.done.some((d) => /Merged #12/.test(d)), "short done lines still count");
});

test("handoff from a long real session that hit its limit (patterns from a real 170-turn Claude Code log)", () => {
  const sk = buildSkeleton(session([
    ["user", "Rewrite the app in Rust and finish the job."],
    ["assistant", "Checking the Rust gate now. Next: the automation preview, then the outcome page."],
    ["assistant", "Each remaining item is blocked on you: sign in to Gmail."],
    ["assistant", "The full check passes: format, clippy and 218 tests."],
    ["user", "i grant you all permission"],
    ["assistant", "Server is up. I'll start a fresh request and listener. Choosing the account that matches the settings."],
    ["assistant", "The full check passes: format, clippy with warnings as errors, 218 tests and a locked build. Bulk review works: both leads now show REVIEWED in `leads.rs`."],
    ["assistant", "The automation preview is now a readable summary. The last fix: a failed sign-in should show the login page with a message, not raw JSON. Testing a deliberately wrong token first."],
    ["assistant", "You've hit your 5-hour limit · resets 10pm (America/Chicago)"],
    ["user", "continue, don't stop, and record a demo video at the end"],
    ["assistant", "You've hit your 5-hour limit · resets 10pm (America/Chicago)"]
  ]));
  const kept = [...sk.decisions, ...sk.facts].join(" | ");
  assert.doesNotMatch(kept, /hit your 5-hour limit/, "a usage-limit message is not a fact");
  assert.match(sk.stopped, /5-hour limit/);
  assert.doesNotMatch(kept, /Server is up|I'll start a fresh|Choosing the account|Checking the Rust gate/, "narration is not a decision or fact");
  assert.equal(sk.next, null, "the agent moved past its old 'Next:'");
  assert.match(sk.inProgress, /failed sign-in should show the login page[\s\S]*wrong token/);
  assert.deepEqual(sk.open, [], "'blocked on you' was answered by the user's later instruction");
  assert.equal(sk.done.filter((d) => /218 tests/.test(d)).length, 1, "the same status said twice is kept once (the latest)");
  assert.match(sk.done.join(" | "), /locked build/);
  assert.match(sk.latest, /demo video/);
  const text = renderHandoff(sk, { from: "claude", turns: 11 });
  assert.match(text, /In progress when the session stopped \(finish this first\): .*failed sign-in/);
  assert.ok(text.indexOf("In progress when") < text.indexOf("### Done"), "where the work stands comes before the lists");
  assert.match(text, /stopped here because it hit its usage limit/);
});

test("a step reported with part of it still to do is open, never done (found running the beta guide)", () => {
  const sk = buildSkeleton(session([
    ["user", "Add a --json flag to the report command and test it."],
    ["assistant", "Added the --json flag in src/report.js; the tests are still to write."],
    ["assistant", "Wrote the parser for `--since` in src/args.js. The `--until` flag is not yet wired in src/args.js. Fixed the remaining 3 lint errors in src/report.js."]
  ]));
  assert.ok(!sk.done.some((d) => /still to write|not yet wired/.test(d)), `unfinished steps aren't done: ${sk.done.join(" | ")}`);
  assert.ok(sk.done.some((d) => /Wrote the parser/.test(d)) && sk.done.some((d) => /Fixed the remaining 3 lint errors/.test(d)), "finished steps still are");
  assert.ok(sk.open.some((o) => /tests are still to write/.test(o)), "an earlier unfinished step is an open item");
  // The beta guide's case: the unfinished step is the last thing the agent said.
  const last = buildSkeleton(session([
    ["user", "Add a --json flag to the report command. The deadline is March 3."],
    ["assistant", "Added the flag in src/report.js; the tests are still to write."]
  ]));
  assert.deepEqual(last.done, []);
  assert.deepEqual(last.open, [], "it's said once, under In progress");
  assert.match(renderHandoff(last), /In progress when the session stopped \(finish this first\): Added the flag in src\/report\.js; the tests are still to write\./);
});

test("real sessions: a bare 'Try again' isn't the latest request; 'yes, use X' is (seen for real)", () => {
  const sk = buildSkeleton(session([["user", "What's left to launch this?"], ["assistant", "The memory gate."], ["user", "Run the memory gate with the 50 MP PNG."], ["assistant", "It timed out."], ["user", "Try again"]]));
  assert.equal(sk.latest, "Run the memory gate with the 50 MP PNG.");
  const yes = buildSkeleton(session([["user", "Pick a database."], ["assistant", "Postgres or MySQL?"], ["user", "yes, use Postgres 17"]]));
  assert.equal(yes.latest, "yes, use Postgres 17");
});

test("a hard-wrapped prompt becomes whole sentences, not one fragment per line (found for real)", async () => {
  // A /goal wrapped at ~90 characters gave the handoff "Never trust a" and "\"this should help\" claim — …" as two facts.
  const prompt = [
    "Optimize this gaming PC. HP ENVY TE01-4xxx, Windows 11 Home build 26200, i7-13700",
    "(16C/24T), 31.7GB RAM, RTX 3060, single C: drive. I game a lot and I suspect background",
    "processes are eating CPU/GPU/RAM without me knowing. Method throughout: measure first,",
    "root-cause from real data not guesswork, fix, then prove it with numbers. Never trust a",
    "\"this should help\" claim — verify it changed something measurable.",
    "",
    "1) DISK SPACE FIRST — C: has only 24GB free of 953GB (2.5%). Windows needs headroom for the",
    "pagefile, shader caches and game updates.",
    "2) BASELINE — capture idle CPU/RAM/GPU/disk with nothing running before changing anything",
    "- keep Docker Desktop",
    "- keep Parsec"
  ].join("\n");
  const s = splitSentences(prompt);
  assert.ok(s.includes("Never trust a \"this should help\" claim — verify it changed something measurable."), s.join("\n"));
  assert.ok(s.includes("HP ENVY TE01-4xxx, Windows 11 Home build 26200, i7-13700 (16C/24T), 31.7GB RAM, RTX 3060, single C: drive."));
  assert.ok(s.includes("Windows needs headroom for the pagefile, shader caches and game updates."));
  assert.ok(!s.some((x) => /^Never trust a$|^pagefile,/.test(x)), "no fragment of a wrapped line on its own");
  assert.ok(s.includes("BASELINE — capture idle CPU/RAM/GPU/disk with nothing running before changing anything"), "a numbered item ends where the next item starts");
  assert.ok(s.includes("keep Docker Desktop") && s.includes("keep Parsec"), "list items stay apart");
});

test("unwrapping leaves short lines, headings, tables and code alone", async () => {
  const { unwrapLines } = await import("../src/handoff.js");
  const text = [
    "Notes",
    "The tests pass now.",
    "## A heading that is long enough to look like a wrapped line of prose here",
    "Next line after the heading",
    "| a table row that is long enough to be mistaken for prose by the joiner |",
    "| another row |",
    "```",
    "const x = someFunctionCallThatIsLongEnoughToLookWrapped(withArguments, andMore",
    "  , more);",
    "```",
    "A line of prose that is long enough and ends with a colon, so it stays:",
    "on its own line."
  ];
  const out = unwrapLines(text);
  assert.equal(out[0], "Notes", "a short label line is not joined to the next");
  assert.ok(out.includes("Next line after the heading"));
  assert.ok(out.includes("| another row |"));
  assert.ok(out.includes("  , more);"), "code inside a fence is never joined");
  assert.ok(out.includes("on its own line."));
});

test("a relay's requirements from a hard-wrapped goal are whole sentences", async () => {
  const { newLedger } = await import("../src/requirements.js");
  const goal = "Add retries to the uploader: three attempts with exponential backoff, starting at two\nseconds, and give up with a clear error that names the file that failed to upload.";
  const items = newLedger(goal).items.map((i) => i.text);
  assert.ok(items.some((t) => /starting at two seconds/.test(t)), items.join(" | "));
  assert.ok(!items.some((t) => /^seconds,/.test(t)));
});

test("the goal is the first real ask, not an opening \"tldr\" or \"hi\" (found for real)", async () => {
  const sk = buildSkeleton(session([
    ["user", "tldr"],
    ["assistant", "The project tracks tennis markets and records forecasts."],
    ["user", "Build a paper-trading loop that starts with $1000 and checks prices every 30 minutes."],
    ["assistant", "I'll set up the loop and a ledger for the trades."],
    ["user", "Also log every hold decision so the cash-out rule can be graded."],
    ["assistant", "Logged."],
    ["user", "helloooooooo"]
  ]));
  assert.match(sk.goal, /^Build a paper-trading loop that starts with \$1000/);
  assert.match(renderHandoff(sk), /Latest request from the user: Also log every hold decision/);
  assert.match(renderHandoff(buildSkeleton(session([["user", "Fix the flaky upload test in ci."], ["assistant", "Fixed."], ["user", "merge it"]]))), /Latest request from the user: merge it/, "a two-word instruction still counts");
  // A session whose only message is short still has a goal.
  assert.equal(buildSkeleton(session([["user", "hello"], ["assistant", "Hi."]])).goal, "hello");
});

test("sentences are never split inside inline code (found for real)", async () => {
  // A relay goal quoting `… "CAN YOU …".` as an example became two broken requirements.
  const goal = "When the summary puts the quoted /goal on its label's line, like `- Active /goal: \"CAN YOU TEST IT. THEN STOP\".`, the goal picks up the next sentence. The goal should be just the quoted ask. Run `npm test`. Then stop.";
  assert.deepEqual(splitSentences(goal), [
    "When the summary puts the quoted /goal on its label's line, like `- Active /goal: \"CAN YOU TEST IT. THEN STOP\".`, the goal picks up the next sentence.",
    "The goal should be just the quoted ask.",
    "Run `npm test`.",
    "Then stop."
  ]);
  assert.deepEqual(splitSentences("It failed. `npm test` passes now."), ["It failed.", "`npm test` passes now."], "a sentence may still start with code");
  const { newLedger } = await import("../src/requirements.js");
  assert.ok(newLedger(goal).items.some((i) => /CAN YOU TEST IT\. THEN STOP".`, the goal picks up/.test(i.text)));
});

test("a relay's own \"continue\" prompts are not the user's request; a correction is (D-243)", () => {
  const brief = "## Brief from cli-baton\n### This project\n- The test command is `node check.js`.\n\n## The task\nAdd add, sub and mul to lib.js\n\nWork in this repository until the task is complete. When you are done, `node check.js` must pass.";
  const s = session([
    ["user", brief], ["assistant", "Added add() to lib.js."],
    ["user", "Continue the task. `node check.js` does not pass yet (2 failed, 1 passed). Failing: sub; mul."], ["assistant", "Added sub() to lib.js."],
    ["user", "The user corrected the task. Where this differs from what was asked before, this holds now:\n- no, use plain function declarations instead of arrow functions\n\nContinue the task. `node check.js` does not pass yet (1 failed, 2 passed)."], ["assistant", "Switched to function declarations."],
    ["user", "Continue the task. `node check.js` does not pass yet (1 failed, 2 passed)."], ["assistant", "Working on mul."]
  ]);
  const h = renderHandoff(buildSkeleton(s));
  assert.match(h, /Latest request from the user: no, use plain function declarations instead of arrow functions/, h);
  assert.doesNotMatch(h, /Latest request from the user: Continue the task/, h);
  assert.doesNotMatch(h, /does not pass yet/, "a test count from an old prompt is no fact for the next agent");
  // Without a correction there is no "latest request" beyond the goal.
  const plain = renderHandoff(buildSkeleton(session([["user", brief], ["assistant", "Added add()."], ["user", "Continue the task. `node check.js` does not pass yet (2 failed, 1 passed)."], ["assistant", "Added sub()."]])));
  assert.doesNotMatch(plain, /Latest request/, plain);
  assert.match(plain, /Goal: Add add, sub and mul to lib\.js/);
});

test("a relay's finished turn isn't handed on as work in progress, or as still to do (D-247)", async () => {
  const { freeBrief } = await import("../src/brief.js");
  // Turns cli-baton ran itself: each one ended on the agent's answer, recorded with the target that gave it.
  const s = new Session("r");
  for (const [role, text] of [["user", "Add add, sub and mul to lib.js"], ["assistant", "Added add() to lib.js."], ["user", "Continue the task."], ["assistant", "Added sub() to lib.js; mul is the last one."]])
    s.apply({ type: "turn", role, text, ...(role === "assistant" ? { actor: { tool: "claude", target: "claude-opus" } } : {}) });
  const sk = buildSkeleton(s);
  assert.equal(sk.inProgress, undefined, "a turn that returned its answer wasn't stopped mid-work");
  const h = renderHandoff(sk, { from: "claude-opus", turns: s.turns.length });
  assert.doesNotMatch(h, /In progress when the session stopped/, h);
  assert.match(h, /Added sub\(\) to lib\.js; mul is the last one\./, "what it said last is still there");
  assert.doesNotMatch(h, /ended on a finished answer, not mid-work/, "a later turn may have been cut off: don't claim the session ended cleanly");
  const b = freeBrief({ cwd: process.cwd(), goal: "Add add, sub and mul to lib.js", verify: "npm test", tool: "codex", handoff: sk });
  assert.doesNotMatch(b.text ?? JSON.stringify(b), /Still to do: Added/, "work an agent finished is not still to do");
});

test("a correction before the first turn ended keeps the request, and all of itself (D-250)", async () => {
  const { usersWords } = await import("../src/handoff.js"), { turnPrompt } = await import("../src/relay.js");
  const st = { goal: "Add an export button.\n\nIt saves a CSV.", verify: "npm test", turns: [], pendingCorrections: ["Use JSON instead.\n\nKeep the old CSV code."] };
  const first = usersWords(turnPrompt(st, null));
  for (const x of ["Add an export button.", "It saves a CSV.", "Use JSON instead.", "Keep the old CSV code."]) assert.ok(first.includes(x), `${x} is missing: ${first}`);
  assert.ok(first.startsWith("Add an export button."), "the request comes first, as the goal"); assert.doesNotMatch(first, /Where this differs|must pass/);
  const later = usersWords(turnPrompt({ ...st, turns: [{ target: "a" }] }, { passed: 1, failed: 1, total: 2, summary: "1 failed" }));
  assert.match(later, /Use JSON instead\.\s+Keep the old CSV code\./); assert.doesNotMatch(later, /does not pass|Continue the task/);
});

test("the goal and the latest request are the user's words, never a prompt cli-baton wrote itself (D-256)", () => {
  // Found for real: a session whose first message was cli-baton's own prompt was handed on with
  // "Goal: What this project has taught earlier agents (recorded by cli-baton …)".
  const own = "### System\n## Project memory\nWhat this project has taught earlier agents (recorded by cli-baton from what actually happened here):\n\nCommands that work here:\n- `npm test` runs the tests";
  const turns = [["user", own], ["assistant", "Fixed the rounding."], ["user", "Make the class page ready for thirty students."], ["assistant", "Started."], ["user", "Also check it on a phone screen."], ["assistant", "Looking."], ["user", "Continue the task. `npm test` passes, but fix this: add a header."]];
  const sk = buildSkeleton({ id: "s", turns: turns.map(([role, text]) => ({ role, text })), notes: [], native: {}, meta: {} });
  assert.match(sk.goal, /^Make the class page ready/);
  assert.match(sk.latest, /phone screen/);
});
