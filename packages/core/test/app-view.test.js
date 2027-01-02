// D-330: the Windows app's screen is built from the dashboard's own report by one plain function,
// so the look can change without touching what it says. These tests pin what it says in every
// state: one plain sentence, only numbers and times the report holds, and "unknown" said as such.
// No agent, no model, no browser: the report is built by hand in the shape dashboardReport returns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appView, momentAt, testsWords, agentName, timeline, settingWords, NOTHING_FINISHED, plainError } from "../src/app-view.js";

const H = 3600000, M = 60000;
const NOW = Date.UTC(2026, 11, 29, 9, 0);
// Times read as "+3h" from NOW, so no test depends on the machine's time zone or language.
const clock = { time: (t) => { const d = Math.round((t - NOW) / M); return d === 0 ? "now" : `${d > 0 ? "+" : ""}${d % 60 === 0 ? `${d / 60}h` : `${d}m`}`; }, day: () => "Tue", hour: (t) => `h${Math.round((t - NOW) / H)}` };
const opts = { now: NOW, clock };

const agents = (over = {}) => [
  { target: "sonnet", adapter: "claude", provider: "anthropic-subscription", state: "ready", window: { name: "five_hour", usedPercent: 40, resetsAt: NOW + 2 * H }, ...over.claude },
  { target: "codex", adapter: "codex", provider: "openai-subscription", state: "ready", window: null, ...over.codex }
];
const base = (more = {}) => ({ at: NOW, firstVisit: false, paused: null, relays: [], queued: [], finished: [], stopped: [], handOvers: [], agents: agents(), counts: {}, ...more });
const relay = (more = {}) => ({ project: "reports-app", path: "/p/reports-app", id: "r1", ref: "r1", goal: "add CSV export to the reports page", branch: "baton/relay-r1", status: "running", phase: "running", agent: "codex", turns: 2, tests: "0 failed, 9 passed", startedAt: NOW - 3 * H, endedAt: null, verification: null, spans: [], ...more });

test("an agent that couldn't be reached rests a few minutes: that is no limit, and isn't called one", () => {
  const rest = (code) => ({ claude: { state: "cooling", until: NOW + 5 * M, code } });
  const v = appView(base({ agents: agents(rest("NETWORK_UNREACHABLE")) }), opts), claude = v.agents.find((a) => a.adapter === "claude");
  assert.deepEqual([claude.state, claude.line], ["resting", `Couldn't be reached; cli-baton asks again from ${opts.clock.time(NOW + 5 * M)}`]);
  assert.equal(v.mood, "idle");
  assert.doesNotMatch(v.headline, /limit/);
  for (const [code, why] of [["TIMEOUT", "Took too long to answer"], ["BACKEND_UNAVAILABLE", "Its company couldn't answer"]]) assert.ok(appView(base({ agents: agents(rest(code)) }), opts).agents[0].line.startsWith(`${why}; `), code);
  const waits = appView(base({ relays: [relay({ phase: "waiting", status: "waiting", agent: null, waitingUntil: NOW + 5 * M })], agents: [agents(rest("NETWORK_UNREACHABLE"))[0]] }), opts);
  assert.match(waits.headline, /^No agent can be reached just now\. /);
});

test("tests are said in words only when the report has a count", () => {
  assert.equal(testsWords("0 failed, 22 passed"), "22 tests pass");
  assert.equal(testsWords("0 failed, 1 passed"), "1 test passes");
  assert.equal(testsWords("3 failed, 22 passed"), "3 of 25 tests fail");
  assert.equal(testsWords("1 failed, 0 passed"), "1 test fails");
  assert.equal(testsWords("0 failed, 0 passed"), null, "nothing ran: no claim");
  assert.equal(testsWords("passed"), null, "no count: no number invented");
  assert.equal(testsWords(null), null);
});

test("agents go by the names people know, and an unknown one by its own id", () => {
  assert.equal(agentName("claude"), "Claude Code");
  assert.equal(agentName("codex"), "Codex");
  assert.equal(agentName("agy"), "Antigravity");
  assert.equal(agentName("sonnet", agents()), "Claude Code", "a target id, through the report's agents");
  assert.equal(agentName("mystery-model", agents()), "mystery-model");
  assert.equal(agentName(null), "An agent");
  assert.equal(agentName("gemini-api"), "Gemini API");
  assert.equal(agentName("deepseek"), "DeepSeek");
  assert.equal(agentName("ollama"), "Ollama");
  assert.equal(agentName("openai-compatible"), "OpenAI-compatible API");
});

test("a reset that isn't today names its day, on the agents list and in the headline", () => {
  // The app's clock says the day for a time that isn't today ("Fri 11:00 PM"); the test's stands in.
  const withDay = { ...clock, when: (t, now) => (t - now > 12 * H ? `Fri ${clock.time(t)}` : clock.time(t)) };
  const week = agents({ claude: { window: { name: "seven_day", usedPercent: 70, resetsAt: NOW + 72 * H } } });
  const v = appView(base({ agents: week }), { now: NOW, clock: withDay });
  assert.equal(v.agents.find((a) => a.name === "Claude Code").line, "30% left of its 7-day limit, resets Fri +72h");
  const at = appView(base({ agents: agents({ claude: { state: "cooling", until: NOW + 72 * H } }) }), { now: NOW, clock: withDay });
  assert.equal(at.agents.find((a) => a.name === "Claude Code").line, "At its limit until Fri +72h");
  assert.match(at.headline, /^Claude Code is at its limit until Fri \+72h\./);
  const soon = appView(base(), { now: NOW, clock: withDay });
  assert.equal(soon.agents.find((a) => a.name === "Claude Code").line, "60% left of its 5-hour limit, resets +2h", "today: the time alone");
});

test("a first visit says nothing has happened yet, with no numbers", () => {
  const v = appView(base({ firstVisit: true, agents: [] }), opts);
  assert.equal(v.mood, "first");
  assert.match(v.headline, /^Nothing has happened yet\./);
  assert.doesNotMatch(v.headline + (v.detail ?? ""), /\d/);
  assert.deepEqual(v.needs, []);
  assert.equal(v.timeline.spans.length, 0);
});

test("can't reach cli-baton: offline, and nothing from an old report is shown as current", () => {
  const v = appView(base({ relays: [relay()] }), { ...opts, offline: true });
  assert.equal(v.mood, "offline");
  assert.match(v.headline, /cli-baton isn't answering/);
  assert.deepEqual(v.needs, []);
  assert.deepEqual(v.agents, []);
});

test("running: which agent, on what, where, and the tests so far", () => {
  const v = appView(base({ relays: [relay()] }), opts);
  assert.equal(v.mood, "running");
  assert.equal(v.headline, "Codex is working on “add CSV export to the reports page” in reports-app.");
  assert.equal(v.detail, "Turn 3. 9 tests pass so far.", "two turns done, the third under way");
});

test("a long goal is cut on one line, and its words are kept as they are", () => {
  const goal = "<b>fix</b> the login redirect so that " + "it works ".repeat(30) + "\nsecond line";
  const v = appView(base({ relays: [relay({ goal })] }), opts);
  assert.ok(v.headline.length < 160, v.headline);
  assert.match(v.headline, /“<b>fix<\/b> the login redirect/, "the text is data: the look escapes it, this function doesn't rewrite it");
  assert.doesNotMatch(v.headline, /second line/);
});

test("getting ready: the project's tests run once before the work starts, and the line says so", () => {
  const r = relay({ agent: null, turns: 0, tests: null, preparing: "tests", spans: [{ ready: true, from: NOW - M, to: NOW, live: true }] });
  const v = appView(base({ relays: [r] }), opts);
  assert.equal(v.detail, "Getting ready: the project's tests run once before the work starts.");
  assert.deepEqual(v.timeline.spans.map((s) => s.name), ["Getting ready"]);
  assert.equal(v.timeline.empty, null, "not \"Nothing ran\" while it gets ready");
  assert.equal(momentAt(v, NOW - 30000).sentence, v.headline);
  const noTests = appView(base({ relays: [relay({ agent: null, turns: 0, tests: null, preparing: "setup", spans: [] })] }), opts);
  assert.equal(noTests.detail, "Getting ready.");
  // Under the lens, after the fact: the tests ran first only when the project has tests.
  const done = (noTests) => appView(base({ finished: [relay({ phase: "finished", status: "done", endedAt: NOW - H, spans: [{ ready: true, ...(noTests ? { noTests } : {}), from: NOW - 3 * H, to: NOW - 2 * H }, { agent: "codex", from: NOW - 2 * H, to: NOW - H }] })] }), opts);
  assert.match(momentAt(done(false), NOW - 2.5 * H).sentence, /: the project's tests ran once first\.$/);
  assert.equal(momentAt(done(true), NOW - 2.5 * H).sentence, "cli-baton was getting ready for “add CSV export to the reports page” in reports-app.");
});

test("a goal whose first line ends in a colon is quoted without it", () => {
  const v = appView(base({ relays: [relay({ goal: "Fix these two bugs, both from our list:\n- the login\n- the export" })] }), opts);
  assert.equal(v.headline, "Codex is working on “Fix these two bugs, both from our list” in reports-app.");
});

test("waiting for a reset: when it carries on, from the report's own reset time", () => {
  const v = appView(base({ relays: [relay({ phase: "waiting", status: "waiting", agent: null, waitingUntil: NOW + 80 * M })], agents: agents({ claude: { state: "cooling", until: NOW + 80 * M }, codex: { state: "cooling", until: NOW + 3 * H } }) }), opts);
  assert.equal(v.mood, "waiting");
  assert.equal(v.headline, "Every agent is at its limit. “add CSV export to the reports page” carries on at +80m.");
});

test("an agent at its limit with nothing running says until when, and who is ready", () => {
  const v = appView(base({ agents: agents({ claude: { state: "cooling", until: NOW + 2 * H } }) }), opts);
  assert.equal(v.mood, "limit");
  assert.equal(v.headline, "Claude Code is at its limit until +2h. Codex is ready.");
});

test("paused comes first: nothing starts, and since when", () => {
  const v = appView(base({ paused: NOW - 30 * M, relays: [relay()] }), opts);
  assert.equal(v.mood, "paused");
  assert.equal(v.headline, "cli-baton is paused since -30m. Nothing starts until you resume.");
  assert.equal(v.paused, true);
});

test("a session stopped at its limit needs you, with the one action that finishes it", () => {
  const stopped = [{ tool: "claude", sessionId: "abc", cwd: "/p/booking-api", at: NOW - 40 * M, ask: "make the delivery date show at checkout", file: "/logs/abc.jsonl", window: "five_hour", until: NOW + H, busy: false }];
  const v = appView(base({ stopped }), opts);
  assert.equal(v.mood, "needs-you");
  assert.equal(v.headline, "Claude Code stopped at its limit in booking-api. Another agent can finish it.");
  assert.equal(v.needs.length, 1);
  assert.deepEqual(v.needs[0].actions.map((a) => [a.label, a.path, a.body]), [["Finish it", "/pickup", { cwd: "/p/booking-api", tool: "claude", session: "abc" }], ["Not now", "/dismiss", { session: "claude|abc" }]]);
});

test("a stopped session in a folder without git says why nothing can finish it", () => {
  const stopped = [{ tool: "codex", sessionId: "x", cwd: "/p/notes", at: NOW - 5 * M, ask: "t", why: "This folder isn't a git project.", hint: "git init", busy: false }];
  const v = appView(base({ stopped }), opts);
  assert.equal(v.needs[0].why, "This folder isn't a git project.");
  assert.deepEqual(v.needs[0].actions.map((a) => a.label), ["Not now"]);
});

test("finished and checked: the work is ready to look at, with its real test count", () => {
  const done = relay({ phase: "finished", status: "done", agent: null, endedAt: NOW - H, tests: "0 failed, 22 passed", verification: { ok: true, full: true }, merged: false, merge: { into: "main" } });
  const v = appView(base({ finished: [done] }), opts);
  assert.equal(v.mood, "finished");
  assert.equal(v.headline, "“add CSV export to the reports page” is done and checked. 22 tests pass.");
  assert.equal(v.finished[0].title, "add CSV export to the reports page");
  assert.equal(v.finished[0].line, "reports-app, -1h, 22 tests pass");
  assert.deepEqual(v.finished[0].actions.map((a) => a.label), ["Keep it", "Open a pull request", "Open the folder", "Dismiss"]);
});

test("done work already merged, or with a pull request, offers no second one", () => {
  const merged = relay({ phase: "finished", status: "done", endedAt: NOW - H, verification: { ok: true, full: true }, merged: true });
  const withPr = relay({ id: "r2", ref: "r2", phase: "finished", status: "done", endedAt: NOW - H, verification: { ok: true, full: true }, merged: false, pr: "https://github.com/o/r/pull/7" });
  const v = appView(base({ finished: [merged, withPr] }), opts);
  assert.deepEqual(v.finished[0].actions.map((a) => a.label), ["Dismiss"]);
  assert.equal(v.finished[1].pr, "https://github.com/o/r/pull/7");
  assert.deepEqual(v.finished[1].actions.map((a) => a.label), ["Dismiss"]);
});

test("a finished task without GitHub: no pull request button, and how to get the work instead (found by hand)", () => {
  const changed = { files: [{ file: "src/money.js", added: 4, removed: 1 }], added: 4, removed: 1, more: 0 };
  const r = relay({ phase: "finished", status: "done", endedAt: NOW - H, merged: false, branch: "baton/relay-7", merge: { into: "main" }, repo: "C:\\work\\shop", prReady: false, prWhy: "This project has no GitHub remote, so there is no pull request to open.", changed });
  const f = appView(base({ finished: [r] }), opts).finished[0];
  assert.ok(!f.actions.some((a) => a.path === "/pr"), "no button that can't work");
  assert.equal(f.prWhy, "This project has no GitHub remote, so there is no pull request to open.");
  assert.deepEqual(f.changed, changed);
  assert.deepEqual(f.commands.map((c) => [c.label, c.command]), [
    ["Look at the changes", 'git -C "C:\\work\\shop" diff main...baton/relay-7'],
    ["Keep the work, in main", 'git -C "C:\\work\\shop" merge baton/relay-7']
  ]);
  assert.ok(f.actions.some((a) => a.label === "Open the folder" && a.path === "/open-folder"));
  // While a pull request is being opened, and once opening it failed.
  const opening = appView(base({ finished: [relay({ ...r, prReady: true, prWhy: null, prOpening: true })] }), opts).finished[0];
  assert.equal(opening.prState, "Opening the pull request…");
  assert.ok(!opening.actions.some((a) => a.path === "/pr"));
  const failed = appView(base({ finished: [relay({ ...r, prReady: true, prWhy: null, prProblem: "gh isn't signed in: run gh auth login" })] }), opts).finished[0];
  assert.equal(failed.prState, "No pull request: gh isn't signed in: run gh auth login.");
});

test("Keep the work says which branch it goes into, switches there first when needed, and is offered only for plain names (found by hand)", () => {
  const changed = { files: [{ file: "a", added: 1, removed: 0 }], added: 1, removed: 0, more: 0 };
  const r = relay({ phase: "finished", status: "done", endedAt: NOW - H, merged: false, branch: "baton/relay-7", merge: { into: "main" }, repo: "C:\\work\\shop", prReady: false, changed, checkedOut: "baton/relay-7" });
  const f = appView(base({ finished: [r] }), opts).finished[0];
  assert.deepEqual(f.commands.map((c) => [c.label, c.command]), [
    ["Look at the changes", 'git -C "C:\\work\\shop" diff main...baton/relay-7'],
    ["Go to main first", 'git -C "C:\\work\\shop" switch main'],
    ["Keep the work, in main", 'git -C "C:\\work\\shop" merge baton/relay-7']
  ]);
  const onMain = appView(base({ finished: [relay({ ...r, checkedOut: "main" })] }), opts).finished[0];
  assert.deepEqual(onMain.commands.map((c) => c.label), ["Look at the changes", "Keep the work, in main"]);
  for (const bad of [{ branch: "x;rm -rf ~" }, { branch: "x&calc" }, { branch: "x$(id)" }, { merge: { into: "m`id`" } }, { repo: 'C:\\a"&calc&"' }, { repo: "/tmp/$(id)" }]) {
    assert.deepEqual(appView(base({ finished: [relay({ ...r, ...bad })] }), opts).finished[0].commands, [], JSON.stringify(bad));
  }
});

test("a dismissed task leaves Finished but stays on the timeline, and can be brought back (found by hand)", () => {
  const r = relay({ phase: "finished", status: "done", endedAt: NOW - H, dismissed: true, verification: { ok: true, full: true, checks: [] }, spans: [{ agent: "codex", from: NOW - 3 * H, to: NOW - H }] });
  const v = appView(base({ finished: [r] }), opts);
  assert.equal(v.finished.length, 0);
  assert.deepEqual(v.timeline.spans.map((s) => s.name), ["Codex"], "the timeline is as it was");
  assert.ok(v.timeline.marks.some((m) => m.kind === "done"));
  assert.equal(v.dismissed.length, 1);
  assert.deepEqual(v.dismissed[0].actions.map((a) => [a.label, a.path, a.body.undo]), [["Bring back", "/dismiss", true]]);
  assert.equal(v.finishedEmpty, "Nothing new here. 1 task you dismissed is under Show dismissed.");
});

test("a session stopped in a folder without git: why, Set it up with what it commits, or the commands to copy", () => {
  const plan = { refuse: null, git: true, files: 2, bytes: 2400000, leftOut: [{ path: ".env", why: "it looks like a secret" }, { path: "node_modules/", why: "it is downloaded" }], leftOutMore: 0, gitignore: true };
  const stopped = [{ tool: "claude", sessionId: "x", cwd: "C:\\work\\shop", at: NOW - 5 * M, ask: "add hours", why: "C:\\work\\shop isn't a git project", hint: "git init", noGit: true, gitSetup: plan, busy: false }];
  const n = appView(base({ stopped }), opts).needs[0];
  assert.equal(n.why, "cli-baton keeps each step of the work in git, apart from your own, so this folder has to be a git project first. Nothing leaves your computer.");
  assert.deepEqual(n.actions.map((a) => [a.label, a.path]), [["Set it up", "/git-setup"], ["Not now", "/dismiss"]]);
  assert.deepEqual(n.actions[0].body, { cwd: "C:\\work\\shop", files: 2, leftOut: [".env", "node_modules/"] }, "what was shown goes with the press");
  assert.equal(n.gitSetup.summary, "Set it up makes it a git project and saves its 2 files (2.3 MB) in it as the first step.");
  assert.deepEqual(n.gitSetup.leftOut, [".env: it looks like a secret", "node_modules/: it is downloaded"]);
  assert.equal(n.gitSetup.gitignore, "A .gitignore file is added that names what is left out.");
  // With something left out, `git add -A` isn't the same as the button: only the button (found by trying it).
  assert.deepEqual(n.commands, []);
  const clean = appView(base({ stopped: [{ ...stopped[0], gitSetup: { ...plan, leftOut: [], gitignore: false } }] }), opts).needs[0];
  assert.deepEqual(clean.commands.map((c) => c.command), ['git -C "C:\\work\\shop" init', 'git -C "C:\\work\\shop" add -A', 'git -C "C:\\work\\shop" commit -m start']);
  const looking = appView(base({ stopped: [{ ...stopped[0], gitSetup: null }] }), opts).needs[0];
  assert.equal(looking.gitSetup.summary, "Looking at what the folder holds…");
  assert.deepEqual(looking.actions.map((a) => a.label), ["Not now"], "no button before it is shown what the button does");
  // A home folder: no button, and why; without git: where to get it.
  const home = appView(base({ stopped: [{ ...stopped[0], gitSetup: { ...plan, refuse: "This folder can't be one project: it is your home folder." } }] }), opts).needs[0];
  assert.deepEqual(home.actions.map((a) => a.label), ["Not now"]);
  assert.equal(home.gitSetup.refuse, "This folder can't be one project: it is your home folder.");
  assert.deepEqual(home.commands, []);
  const noGit = appView(base({ stopped: [{ ...stopped[0], gitSetup: { ...plan, git: false, refuse: "Git isn't on this computer." } }] }), opts).needs[0];
  assert.deepEqual(noGit.gitSetup.link, { label: "Get Git for Windows", url: "https://git-scm.com/install/windows" });
});

test("changed test expectations are a question, not a failure: each change, and Accept or Not this way (D-355)", () => {
  const q = { tests: 4, changes: [{ file: "src/money.test.js", old: "expect(fmt(0)).toBe('+$0.00')", new: "expect(fmt(0)).toBe('$0.00')" }] };
  const r = relay({ phase: "finished", status: "stuck", goal: "show zero without a sign, everywhere", endedAt: NOW - 5 * M, summary: "`npx vitest run` passes, and the work is ready, with a question: it changed what 4 existing tests expect.", question: q });
  const v = appView(base({ finished: [r] }), opts);
  assert.equal(v.mood, "needs-you");
  assert.equal(v.headline, "“show zero without a sign, everywhere” is ready, with a question: it changed what 4 existing tests expect.");
  const n = v.needs[0];
  assert.equal(n.kind, "question");
  assert.equal(n.title, "“show zero without a sign, everywhere” is ready, with a question");
  assert.equal(n.line, "It changed what 4 existing tests expect.");
  assert.deepEqual(n.changes, q.changes);
  // A removed check is said in the sentence, and a list cut at 20 says how many more and how to see them.
  const more = appView(base({ finished: [relay({ ...r, question: { changed: 4, removed: 2, more: 10, command: "git diff abc HEAD -- .", changes: [{ kind: "removed", file: "a.test.js", old: "expect(refund).toBe(0);" }] } })] }), opts).needs[0];
  assert.equal(more.line, "It changed what 4 existing tests expect and removed 2 checks.");
  assert.deepEqual([more.more, more.command], [10, "git diff abc HEAD -- ."]);
  assert.deepEqual(n.actions.map((a) => [a.label, a.path, a.body.answer]), [["Accept the changes", "/answer", "accept"]]);
  assert.deepEqual([n.words.label, n.words.path, n.words.body.answer], ["Not this way", "/answer", "refuse"], "Not this way is a box for the person's words (D-365)");
  assert.ok(!v.needs.some((x) => x.kind === "failed"), "it isn't listed as a failure too");
});

test("a finished task lists what was asked, in the person's words, each with how it was shown", () => {
  const asked = [{ text: "Show zero without a sign.", met: true, how: "shown in src/money.js line 12" }, { text: "Keep npm test passing.", met: true, how: "npm test passes" }];
  const v = appView(base({ finished: [relay({ phase: "finished", status: "done", endedAt: NOW - H, verification: { ok: true, full: true, checks: [] }, asked })] }), opts);
  assert.deepEqual(v.finished[0].asked, asked);
});

test("turns of the same agent that follow each other are one bar on the timeline (found by hand)", () => {
  const r = relay({ phase: "finished", status: "done", endedAt: NOW - H, spans: [{ agent: "codex", from: NOW - 4 * H, to: NOW - 3 * H }, { agent: "codex", from: NOW - 3 * H + 20000, to: NOW - 2 * H }, { agent: "sonnet", from: NOW - 2 * H, to: NOW - H }] });
  const v = appView(base({ finished: [r] }), opts);
  assert.deepEqual(v.timeline.spans.map((s) => [s.name, s.from, s.to]), [["Codex", NOW - 4 * H, NOW - 2 * H], ["Claude Code", NOW - 2 * H, NOW - H]]);
});

test("failed: what couldn't be finished, and its own first line of why", () => {
  const stuck = relay({ phase: "finished", status: "stuck", endedAt: NOW - 2 * H, summary: "No progress in 4 turns: the same 3 tests fail.\nmore", verification: { ok: false, full: true, problems: ["3 tests fail"] } });
  const v = appView(base({ finished: [stuck] }), opts);
  assert.equal(v.mood, "failed");
  assert.equal(v.headline, "“add CSV export to the reports page” couldn't be finished: No progress in 4 turns: the same 3 tests fail.");
  assert.equal(v.needs[0].kind, "failed");
});

test("a stopped task says why in a sentence written for the app, never the relay's line cut in a word (D-358)", () => {
  // Found for real: "… tests or the output they expect (snapshots, golden files) w…." on the app's screen.
  const r = relay({ phase: "finished", status: "stuck", endedAt: NOW - H, why: "the agents made no progress in 4 turns", summary: "No progress in 4 turns (claude, codex): the same 3 tests fail: a > b, c > d, e > f. Work so far is on baton/relay-1." });
  const v = appView(base({ finished: [r] }), opts);
  assert.equal(v.headline, "“add CSV export to the reports page” couldn't be finished: the agents made no progress in 4 turns.");
  assert.equal(v.needs[0].line, "What it did so far is saved in git, separately from your own work.");
  // An older relay with only its log line: the first sentence, cut at a word when it is long, and never "….".
  const long = "`npx vitest run` passes, but the task isn't verified after 2 tries on the same code: tests or the output they expect (snapshots, golden files) were changed, and the original tests fail. More.";
  const old = appView(base({ finished: [relay({ phase: "finished", status: "stuck", endedAt: NOW - H, summary: long })] }), opts);
  assert.doesNotMatch(old.headline, /…\./);
  assert.doesNotMatch(old.headline, /\b[a-z]…/, "not cut in the middle of a word");
  assert.doesNotMatch(old.needs[0].line, /`/, "no backticks from the log line");
});

test("an unfinished task says why in plain words, never the relay's own log line", () => {
  // Seen in a first-time run: the summary of a relay whose work couldn't be shown to do what was asked.
  const summary = "`npm test` passes on commit 540ee84, but after 3 checks the work still isn't shown to do what was asked: R1 \"Show the delivery date at checkout.\" (no verdict).";
  const r = relay({ goal: "Show the delivery date at checkout.", phase: "finished", status: "unverified", endedAt: NOW - H, tests: "0 failed, 1 passed", summary, verification: { ok: false, full: true, problems: ["R1 not shown"] } });
  const v = appView(base({ finished: [r] }), opts);
  assert.equal(v.headline, "“Show the delivery date at checkout.” couldn't be finished: its tests pass, but it couldn't be shown to do what was asked.");
  assert.equal(v.needs[0].line, "What it did so far is saved in git, separately from your own work.");
  for (const text of [v.headline, v.needs[0].line, v.needs[0].title]) assert.doesNotMatch(text, /`|\bR\d+\b|verdict|\b[0-9a-f]{7,}\b/, text);
  const failing = appView(base({ finished: [{ ...r, tests: "2 failed, 1 passed" }] }), opts);
  assert.equal(failing.headline, "“Show the delivery date at checkout.” couldn't be finished: 2 of 3 tests still fail.");
  const limit = appView(base({ finished: [{ ...r, status: "limit", summary: "every target cooling" }] }), opts);
  assert.equal(limit.headline, "“Show the delivery date at checkout.” couldn't be finished: every agent reached its limit first.");
});

test("finished work's card quotes the request, so a request ending in a full stop still reads", () => {
  const done = relay({ goal: "Show the delivery date at checkout.", phase: "finished", status: "done", endedAt: NOW - H, tests: "0 failed, 1 passed", verification: { ok: true, full: true }, merged: false });
  assert.equal(appView(base({ finished: [done] }), opts).finished[0].card, "“Show the delivery date at checkout.” is ready");
  const unchecked = { ...done, verification: { ok: true, full: false } };
  assert.equal(appView(base({ finished: [unchecked] }), opts).finished[0].card, "“Show the delivery date at checkout.” is done, not fully checked");
});

test("dismissed work isn't news, and an interrupted relay offers Resume", () => {
  const gone = relay({ phase: "finished", status: "stuck", endedAt: NOW - 2 * H, dismissed: true });
  const cut = relay({ id: "r9", ref: "r9", phase: "interrupted", status: "running", agent: null });
  const v = appView(base({ finished: [gone], relays: [cut] }), opts);
  assert.equal(v.mood, "needs-you");
  assert.equal(v.needs.length, 1);
  assert.deepEqual(v.needs[0].actions.map((a) => [a.label, a.path]), [["Resume", "/resume"], ["Dismiss", "/dismiss"]]);
});

test("nothing running and nothing new: the agents are ready, said plainly", () => {
  const v = appView(base(), opts);
  assert.equal(v.mood, "idle");
  assert.equal(v.headline, "Nothing is running. Claude Code and Codex are ready.");
});

test("an agent that isn't signed in says so on the agents list", () => {
  const v = appView(base({ agents: agents({ codex: { state: "unavailable", code: "AUTH_REQUIRED" } }) }), opts);
  const codex = v.agents.find((a) => a.name === "Codex");
  assert.equal(codex.state, "signed-out");
  assert.equal(codex.line, "Not signed in");
  const claude = v.agents.find((a) => a.name === "Claude Code");
  assert.equal(claude.line, "60% left of its 5-hour limit, resets +2h");
  assert.equal(v.agents.find((a) => a.name === "Codex" && a.state === "signed-out").left, null, "no reading: no number");
});

test("usage left is said only from a reading; without one, unknown", () => {
  const v = appView(base(), opts);
  assert.equal(v.agents.find((a) => a.name === "Codex").line, "Ready. Usage left unknown");
});

test("the timeline spans the work it has: 20 minutes, a night, or two days", () => {
  const short = timeline(base({ relays: [relay({ spans: [{ agent: "sonnet", from: NOW - 20 * M, to: NOW - 2 * M }] })] }), opts);
  assert.ok(short.to - short.from < 40 * M, "a 20-minute job isn't drawn on eight hours");
  assert.ok(short.ticks.length >= 4 && short.ticks.length <= 12, `ticks: ${short.ticks.length}`);
  const night = timeline(base({ relays: [relay({ spans: [{ agent: "sonnet", from: NOW - 8 * H, to: NOW - 4 * H }, { agent: "codex", from: NOW - 4 * H, to: NOW, live: true }] })] }), opts);
  assert.deepEqual(night.spans.map((s) => s.name), ["Claude Code", "Codex"]);
  assert.ok(night.ticks.length >= 4 && night.ticks.length <= 12);
  const twoDays = timeline(base({ finished: [relay({ phase: "finished", status: "done", spans: [{ agent: "codex", from: NOW - 47 * H, to: NOW - 30 * H }, { agent: "sonnet", from: NOW - 20 * H, to: NOW - 1 * H }] })] }), opts);
  assert.ok(twoDays.to - twoDays.from >= 47 * H);
  assert.ok(twoDays.ticks.length <= 12, `ticks: ${twoDays.ticks.length}`);
});

test("with nothing to show the timeline is empty and says the span it looked at", () => {
  const t = timeline(base(), opts);
  assert.equal(t.spans.length, 0);
  assert.equal(t.empty, "Nothing ran in the last 8 hours.");
  assert.equal(t.to, NOW);
});

test("a wait for a reset is drawn as a wait, ending at the real reset", () => {
  const t = timeline(base({ relays: [relay({ phase: "waiting", spans: [{ agent: "sonnet", from: NOW - 2 * H, to: NOW - H }, { wait: true, from: NOW - H, to: NOW + 30 * M }] })] }), opts);
  const w = t.spans.find((s) => s.wait);
  assert.equal(w.to, NOW + 30 * M);
  assert.ok(t.to >= NOW + 30 * M, "the reset ahead is on the line");
});

test("the lens says what happened at a moment, from the spans and marks only", () => {
  const r = relay({ spans: [{ agent: "sonnet", from: NOW - 4 * H, to: NOW - 2 * H }, { agent: "codex", from: NOW - 2 * H, to: NOW, live: true }] });
  const stopped = [{ tool: "claude", sessionId: "s", cwd: "/p/reports-app", at: NOW - 2 * H, ask: "t", busy: true }];
  const v = appView(base({ relays: [r], stopped }), opts);
  assert.equal(momentAt(v, NOW - 3 * H).sentence, "Claude Code was working on “add CSV export to the reports page” in reports-app.");
  assert.equal(momentAt(v, NOW - H).sentence, "Codex was working on “add CSV export to the reports page” in reports-app.");
  assert.equal(momentAt(v, NOW).sentence, v.headline, "now is the headline");
  assert.equal(momentAt(v, NOW - 6 * H).sentence, "Nothing was running.");
  assert.equal(momentAt(v, NOW - 2 * H + 30000).sentence, "Claude Code stopped at its limit in reports-app.", "a mark close by wins");
});

test("an agent at its limit shows no usage bar: its words and its bar never disagree", () => {
  // A reading taken before the limit (38% used) beside "at its limit": the bar would say 62% left.
  const v = appView(base({ agents: agents({ claude: { state: "cooling", until: NOW + 2 * H, window: { name: "five_hour", usedPercent: 38, resetsAt: NOW + 2 * H } } }) }), opts);
  const claude = v.agents.find((a) => a.name === "Claude Code");
  assert.equal(claude.state, "limit");
  assert.equal(claude.left, null);
  assert.equal(claude.line, "At its limit until +2h");
});

test("at a limit with nobody to take over, the screen says so, and why", () => {
  const v = appView(base({ agents: agents({ claude: { state: "cooling", until: NOW + 3 * H }, codex: { state: "unavailable", code: "AUTH_REQUIRED" } }) }), opts);
  assert.equal(v.mood, "limit");
  assert.equal(v.headline, "Claude Code is at its limit until +3h. No other agent can take over: Codex isn't signed in.");
  const alone = appView(base({ agents: [agents({ claude: { state: "cooling", until: NOW + 3 * H } })[0]] }), opts);
  assert.equal(alone.headline, "Claude Code is at its limit until +3h. No other agent can take over: no other agent is installed.");
});

test("a stopped session offers another agent only when one can work", () => {
  const stopped = [{ tool: "claude", sessionId: "q", cwd: "/p/api", at: NOW - 5 * M, ask: "t", busy: false }];
  const v = appView(base({ stopped, agents: agents({ claude: { state: "cooling", until: NOW + H }, codex: { state: "unavailable", code: "AUTH_REQUIRED" } }) }), opts);
  assert.equal(v.headline, "Claude Code stopped at its limit in api. No other agent can take over: Codex isn't signed in.");
  assert.deepEqual(v.needs[0].actions.map((a) => a.label), ["Not now"], "no Finish it when nobody can");
});

test("an agent counts as ready when any of its models is, not only its first", () => {
  // Codex with two models: the first at its limit, the second ready. Codex can take over.
  const codex = [
    { target: "gpt-5", adapter: "codex", provider: "openai-subscription", model: "gpt-5", state: "cooling", until: NOW + 2 * H, window: { name: "five_hour", usedPercent: 100, resetsAt: NOW + 2 * H } },
    { target: "gpt-5-mini", adapter: "codex", provider: "openai-subscription", model: "gpt-5-mini", state: "ready", window: { name: "five_hour", usedPercent: 30, resetsAt: NOW + 4 * H } }
  ];
  const claude = { ...agents()[0], state: "cooling", until: NOW + H };
  const stopped = [{ tool: "claude", sessionId: "q", cwd: "/p/api", at: NOW - 5 * M, ask: "t", busy: false }];
  const v = appView(base({ stopped, agents: [claude, ...codex] }), opts);
  assert.equal(v.headline, "Claude Code stopped at its limit in api. Another agent can finish it.");
  assert.deepEqual(v.needs[0].actions.map((a) => a.label), ["Finish it", "Not now"]);
  const row = v.agents.find((a) => a.name === "Codex");
  assert.equal(row.state, "ready");
  assert.equal(row.left, 70, "the bar is the ready model's");
  assert.equal(row.line, "70% left of its 5-hour limit, resets +4h. One model is at its limit until +2h");
  assert.equal(appView(base({ agents: [claude, ...codex] }), opts).headline, "Claude Code is at its limit until +1h. Codex is ready.");
  // Every model at its limit: the agent is, until the first of them resets.
  const both = codex.map((t) => ({ ...t, state: "cooling", until: t.target === "gpt-5" ? NOW + 2 * H : NOW + 3 * H }));
  const w = appView(base({ stopped, agents: [claude, ...both] }), opts);
  assert.equal(w.agents.find((a) => a.name === "Codex").line, "At its limit until +2h");
  assert.deepEqual(w.needs[0].actions.map((a) => a.label), ["Not now"]);
});

test("the app's settings have short words of their own, with no command in them", () => {
  for (const name of ["takeover", "use-leftover", "screenshot", "hand-over", "permissions", "keep-awake"]) {
    const w = settingWords(name);
    assert.ok(w.label && w.help, name);
    for (const text of [w.label, w.help, ...Object.values(w.choices ?? {})]) {
      assert.doesNotMatch(text, /--|`|cli-baton |\bwatch\b|\brelay\b|hand-over-at|takeover|\bntfy\b|Telegram/i, `${name}: ${text}`);
    }
    assert.ok(w.help.split(/[.!?](\s|$)/).filter((x) => x && x.trim()).length === 1, `${name}: one sentence`);
  }
  assert.equal(settingWords("nothing-like-it"), null);
});

test("with nothing finished, the Finished page says so in three words, then what will show there", () => {
  assert.equal(NOTHING_FINISHED, "Nothing finished yet. Finished work shows here, ready to look at.");
});

test("a settings file that can't be read comes first: cli-baton starts no work, and starting over is one press", () => {
  const v = appView(base({ settingsUnreadable: { file: "C:\\Users\\me\\.config\\cli-baton\\settings.json", why: "it isn't valid JSON" }, relays: [relay()] }), opts);
  assert.equal(v.mood, "needs-you");
  assert.equal(v.headline, "Your settings file can't be read, so cli-baton starts no work until it is fixed.");
  const n = v.needs[0];
  assert.equal(n.kind, "settings");
  assert.match(n.line, /isn't valid JSON/);
  assert.match(n.line, /safe permissions/);
  assert.match(n.line, /settings\.json\.unreadable/, "says the old file is kept, and where");
  assert.deepEqual(n.actions, [{ label: "Start over with the defaults", path: "/settings", body: { resetAll: true } }]);
});

test("a full drive or a file held by another program is said plainly, with what to do; other errors stay as they are", () => {
  assert.equal(plainError("ENOSPC: no space left on device, open 'C:\\Users\\me\\.config\\cli-baton\\settings.json'"), "The drive is full, so cli-baton couldn't save that. Free some space, then try again.");
  assert.equal(plainError("EBUSY: resource busy or locked, rename 'a' -> 'b'"), "Another program is using one of cli-baton's files, often antivirus checking it. Try again in a moment.");
  assert.equal(plainError("EPERM: operation not permitted, open 'x'"), "Another program is using one of cli-baton's files, often antivirus checking it. Try again in a moment.");
  assert.equal(plainError("no such setting"), "no such setting");
  // On a Mac, EPERM and git's "Operation not permitted" mean macOS keeps cli-baton out of a folder (Documents, the
  // Desktop, iCloud Drive) until the person allows it: say that, and where, not that another program holds a file.
  const mac = "macOS doesn't let cli-baton into that folder. To allow it: System Settings → Privacy & Security → Files and Folders, then cli-baton.";
  assert.equal(plainError("EPERM: operation not permitted, scandir '/Users/me/Documents/shop'", "darwin"), mac);
  assert.equal(plainError("fatal: cannot open '.git/HEAD': Operation not permitted", "darwin"), mac);
  assert.equal(plainError("EBUSY: resource busy or locked, rename 'a' -> 'b'", "darwin"), "Another program is using one of cli-baton's files, often antivirus checking it. Try again in a moment.");
  assert.equal(plainError(""), "");
});

test("the timeline always names some of its times, whatever length and minute it starts at", () => {
  for (const length of [12, 28, 34, 45, 55, 70, 100, 130, 200, 400]) for (let start = 0; start < 60; start += 7) {
    const now = NOW + start * M;
    const l = timeline(base({ at: now, relays: [relay({ spans: [{ agent: "sonnet", from: now - length * M, to: now - 1 * M }] })] }), { ...opts, now });
    const named = l.ticks.filter((t) => t.major).length;
    assert.ok(named >= 2 && named <= 12, `${length} minutes from ${start} past: ${named} of ${l.ticks.length} ticks have a name`);
  }
});

test("while an agent checks the finished work, the app says who is checking", () => {
  const v = appView(base({ relays: [relay({ agent: null, turns: 2, checkingBy: "agy-best" })], agents: [{ target: "agy-best", adapter: "agy", state: "ready" }] }), opts);
  assert.match(v.headline, /^Antigravity is checking the work on “/);
  assert.doesNotMatch(v.detail ?? "", /Turn/);
});
