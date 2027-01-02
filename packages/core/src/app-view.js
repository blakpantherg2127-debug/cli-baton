// What the Windows app's screen says (D-330), worked out from the dashboard's own report
// (dashboardReport) by plain functions. The look only draws this: it can be replaced without
// touching what is said, and this file runs unchanged in Node (tests) and in the app's page.
//
// Rules it keeps: one sentence says what is going on, in plain words; every number and time comes
// from the report; what the report doesn't know is said to be unknown, never guessed. Text from
// projects and agents (goals, folder names, reasons) is passed on as data: the look escapes it.
// No Node import here: the page loads this file as it is.
import { runsTests, commandSteps } from "./test-commands.js";
import { windowLabel } from "./words.js";
import { questionWords } from "./question.js";

const M = 60000, H = 60 * M;
const NAMES = { claude: "Claude Code", codex: "Codex", "gemini-cli": "Gemini CLI", gemini: "Gemini CLI", agy: "Antigravity", opencode: "OpenCode", pi: "Pi", "gemini-api": "Gemini API", deepseek: "DeepSeek", ollama: "Ollama", "openai-compatible": "OpenAI-compatible API" };

const pad2 = (n) => String(n).padStart(2, "0");
/** The clock the words use. Tests pass their own, so nothing depends on the machine's time zone. */
export const localClock = {
  time: (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
  when: (t, now = Date.now()) => new Date(t).toDateString() === new Date(now).toDateString() ? localClock.time(t) : new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }),
  hour: (t) => new Date(t).toLocaleTimeString([], { hour: "numeric" }),
  day: (t) => new Date(t).toLocaleDateString([], { weekday: "short" }),
  hm: (t) => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
};

/** An agent's name as people know it: from an adapter ("claude") or a target id ("sonnet") through the report's agents. */
export function agentName(id, agents = []) {
  if (id == null || id === "") return "An agent";
  const t = agents.find((a) => a.target === id);
  if (t) return NAMES[t.adapter] ?? t.adapter ?? String(id);
  return NAMES[id] ?? String(id);
}

/** "22 tests pass" / "3 of 25 tests fail", only from a summary with counts ("0 failed, 22 passed"). */
export function testsWords(summary) {
  const m = /(\d+) failed, (\d+) passed/.exec(String(summary ?? ""));
  if (!m) return null;
  const failed = Number(m[1]), passed = Number(m[2]), all = failed + passed;
  if (!all) return null;
  if (!failed) return passed === 1 ? "1 test passes" : `${passed} tests pass`;
  return all === failed ? (failed === 1 ? "1 test fails" : `${failed} tests fail`) : `${failed} of ${all} tests fail`;
}

/** How long, in words: "2 minutes", "1 hour 5 minutes". */
function forHow(ms) {
  const m = Math.max(1, Math.round(ms / 60000)), h = Math.floor(m / 60), r = m % 60;
  const mm = (n) => (n === 1 ? "1 minute" : `${n} minutes`);
  return h ? `${h === 1 ? "1 hour" : `${h} hours`}${r ? ` ${mm(r)}` : ""}` : mm(m);
}
/** Quiet for this long, a turn says so: thinking, or a long command (D-364). */
export const QUIET_MS = 5 * 60000;

/**
 * What the agent is on right now, in short lines, the most useful first (D-364): its file or command, the latest
 * test count, how long this turn has gone. When nothing has happened for a while, a quiet line takes the first one's
 * place. A line can have a title with the whole of it (the file's path, the whole command). From the relay's notes.
 */
export function nowWords(live, now, { turn = 0 } = {}) {
  if (!live) return null;
  const lines = [];
  const name = (f) => String(f).split(/[\\/]/).filter(Boolean).at(-1) ?? String(f);
  const doing = live.file ? { text: `${{ changing: "Changing", writing: "Writing", reading: "Reading" }[live.doing] ?? "Working on"} ${name(live.file)}`, title: String(live.file) }
    : live.command ? { text: runsTests(live.command) ? "Running the tests" : `Running ${shortCommand(live.command)}`, title: String(live.command) } : null;
  const last = Number.isFinite(live.at) ? live.at : live.since;
  if (Number.isFinite(last) && now - last >= QUIET_MS) lines.push({ text: `Nothing new for ${forHow(now - last)}`, title: `It may be thinking, or a long command may be running${live.command ? `: ${live.command}` : "."}` });
  else if (doing) lines.push(doing);
  const t = live.tests, all = t ? (t.passed ?? 0) + (t.failed ?? 0) : 0;
  if (all) lines.push({ text: t.failed ? `${t.passed} of ${all} ${all === 1 ? "test passes" : "tests pass"}` : `All ${all === 1 ? "1 test passes" : `${all} tests pass`}` });
  if (Number.isFinite(live.since)) lines.push({ text: `${turn > 1 ? `Turn ${turn}, ` : ""}${forHow(now - live.since)} so far` });
  return { lines };
}
/** A long command, cut to what it does: its first step, at most a few words. */
function shortCommand(command) {
  const step = commandSteps(command).find((x) => !/^(?:cd|Set-Location|pushd)\s/i.test(x)) ?? String(command);
  const words = step.replace(/\s+/g, " ").trim().split(" ");
  let out = "";
  for (const w of words) { if ((out ? `${out} ${w}` : w).length > 28) return `${out || w.slice(0, 27)}…`; out = out ? `${out} ${w}` : w; }
  return out + (commandSteps(command).length > 1 ? " …" : "");
}

/** A text's first non-empty line, cut at `max` characters. */
export function oneLine(text, max = 90) {
  const l = String(text ?? "").split(/\r?\n/).map((x) => x.trim()).find(Boolean) ?? "";
  if (l.length <= max) return l;
  // Cut after a word, never in the middle of one (D-358).
  const cut = l.slice(0, max - 1).replace(/\s+\S*$/, "").replace(/[\s,;:(–-]+$/, "");
  return `${cut || l.slice(0, max - 1)}…`;
}
/**
 * The first sentence of a log line, for the screen (D-358): without backticks, and when it is long, cut after a
 * word with "…" and no full stop after it, never in the middle of a word.
 */
export function sentence(text, max = 160) {
  const l = oneLine(String(text ?? "").replace(/`([^`]*)`/g, "$1"), 100000);
  const first = (/^.*?[.!?](?=\s|$)/.exec(l)?.[0] ?? l).replace(/[.!?]$/, "");
  if (first.length <= max) return first;
  const cut = first.slice(0, max).replace(/\s+\S*$/, "").replace(/[\s,;:(–-]+$/, "");
  return `${cut}…`;
}
const folder = (p) => String(p ?? "").split(/[\\/]/).filter(Boolean).pop() ?? String(p ?? "");
// A goal's first line that leads into a list ends in a colon, which reads oddly in quotes: it is left out.
const quoted = (goal) => (goal ? `“${oneLine(goal).replace(/\s*:$/, "")}”` : "a task");
const where = (r) => (r.project ? ` in ${r.project}` : "");
const isVerified = (r) => r.status === "done" && Boolean(r.verification?.ok && r.verification?.full);
const andList = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** What a limit's row says, `at` writing a time. */
const limitLine = (until, at) => (until ? `At its limit until ${at(until)}` : "At its limit; the reset time isn't known");
const isAre = (xs) => (xs.length === 1 ? "is" : "are");

/** A reset time, with its day when it isn't today: a 7-day limit can reset days from now. */
const resetAt = (clock, t, now) => (clock.when ? clock.when(t, now) : clock.time(t));

// Which of an agent's models speaks for it: the one that can work, before one that can't (D-330).
const RANK = { working: 0, ready: 1, unknown: 2, resting: 3, limit: 4, unavailable: 5, "signed-out": 6 };
// An agent rests a few minutes after these: no limit, and not called one.
const RESTS = { NETWORK_UNREACHABLE: "Couldn't be reached", BACKEND_UNAVAILABLE: "Its company couldn't answer", TIMEOUT: "Took too long to answer" };

/**
 * One row per agent, from all of its models (targets): it is as ready as its readiest model, and at
 * its limit only when every model is, until the first of them resets.
 */
function agentRows(report, now, clock, busy) {
  const at = (t) => resetAt(clock, t, now);
  const groups = new Map();
  for (const a of report.agents ?? []) {
    const key = a.adapter ?? a.target;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  const rows = [];
  for (const [key, targets] of groups) {
    const name = agentName(key);
    const models = targets.map((a) => {
      const w = a.window;
      const left = w && Number.isFinite(w.usedPercent) ? Math.max(0, Math.round(100 - w.usedPercent)) : null;
      const leftWords = left == null ? "Usage left unknown" : `${left}% left of its ${windowLabel(w.name)} limit${w.resetsAt ? `, resets ${at(w.resetsAt)}` : ""}`;
      let state, line;
      if (a.state === "unavailable" && a.code === "AUTH_REQUIRED") { state = "signed-out"; line = "Not signed in"; }
      else if (a.state === "unavailable") { state = "unavailable"; line = oneLine(a.reason, 80) || "Can't be used right now"; }
      else if (a.state === "cooling" && RESTS[a.code]) { state = "resting"; line = `${RESTS[a.code]}; cli-baton asks again ${a.until ? `from ${at(a.until)}` : "in a few minutes"}`; }
      else if (a.state === "cooling" || a.state === "over-budget") state = "limit";
      else if (busy.has(key)) { state = "working"; line = `Working now. ${leftWords}`; }
      else if (a.state === "ready") { state = "ready"; line = left == null ? "Ready. Usage left unknown" : leftWords; }
      else { state = "unknown"; line = "Its state isn't known"; }
      return { a, state, line, left };
    });
    const best = models.reduce((b, m) => (RANK[m.state] < RANK[b.state] ? m : b));
    const limited = models.filter((m) => m.state === "limit");
    const first = (xs) => xs.map((m) => m.a.until).filter(Boolean).sort((x, y) => x - y)[0] ?? null;
    let { state, line } = best, until = best.a.until ?? null, own = null;
    if (state === "limit") {
      // Over a spending cap only when every model is; otherwise it is a usage limit.
      const cap = limited.every((m) => m.a.state === "over-budget");
      until = first(limited);
      line = cap ? `Over the spending cap you set${until ? ` until ${at(until)}` : ""}` : limitLine(until, at);
    } else if ((state === "ready" || state === "working") && limited.length) {
      const first0 = first(limited);
      own = line;
      line += limited.length === 1 ? `. One model is at its limit${first0 ? ` until ${at(first0)}` : ""}` : `. ${limited.length} models are at their limit`;
    }
    // A bar says how much is left; at a limit nothing is, whatever an older reading says (D-330).
    rows.push({ name, adapter: targets[0].adapter ?? null, state, line, own: own ?? line, left: state === "ready" || state === "working" ? best.left : null, until });
  }
  return rows;
}

/**
 * What a row of the Agents page says (D-399): { state, line, left }. `row.limit` ({ until }): that very model ran out, and
 * other models of its agent may still work. `apart`: another row of that agent says so, and this one needn't.
 */
export function orderRow(row, agent, { apart = false, now = Date.now(), clock = localClock } = {}) {
  const until = row.limit?.until ?? null;
  if (row.limit && !(until && until <= now)) return { state: "limit", line: limitLine(until, (t) => resetAt(clock, t, now)), left: null };
  const note = row.note ? row.note[0].toUpperCase() + row.note.slice(1) : null;
  return { state: agent?.state ?? null, line: (apart ? agent?.own : agent?.line) ?? note, left: agent?.left ?? null };
}

/** Why no other agent than `adapter` can work now, in words, or null when one can. */
function nobodyElse(agents, adapter) {
  const others = agents.filter((a) => a.adapter !== adapter);
  if (others.some((a) => a.state === "ready" || a.state === "working")) return null;
  if (!others.length) return "no other agent is installed";
  return andList(others.map((a) => `${a.name} ${a.state === "signed-out" ? "isn't signed in" : a.state === "limit" ? "is at its limit too" : "can't be used right now"}`));
}

/**
 * Why a relay ended unfinished, in plain words, for the endings whose summary is a log line (commits,
 * requirement ids, verdicts): null for the others, whose summary already reads as a sentence (D-338).
 */
function plainWhy(r) {
  const tests = testsWords(r.tests), failing = /fails?$/.test(tests ?? "") && !/^0 /.test(tests ?? "");
  if (r.status === "unverified") return failing ? tests.replace(/ (fails?)$/, " still $1") : tests ? "its tests pass, but it couldn't be shown to do what was asked" : "it couldn't be shown to do what was asked";
  if (r.status === "limit") return "every agent reached its limit first";
  if (r.status === "needs-review") return "it waits for a review";
  if (r.status === "changes-requested") return "the review asked for changes";
  return null;
}

/** What needs the person, most pressing first; each with the dashboard's own action for it. */
function needsList(report, now, clock, agents = []) {
  const first = [];
  if (report.settingsUnreadable) {
    const { file, why } = report.settingsUnreadable;
    first.push({ kind: "settings", title: "Your settings file can't be read", line: `${file}: ${why}. Until it is fixed or replaced, cli-baton starts no work and agents only get safe permissions. Starting over puts the defaults in place and keeps the old file beside it, as settings.json.unreadable.`, at: null, headline: "Your settings file can't be read, so cli-baton starts no work until it is fixed.", actions: [{ label: "Start over with the defaults", path: "/settings", body: { resetAll: true } }] });
  }
  const out = [];
  for (const x of report.stopped ?? []) {
    if (x.busy) continue;
    const name = agentName(x.tool), place = folder(x.cwd), nobody = agents.length ? nobodyElse(agents, x.tool) : null;
    const actions = [];
    if (!x.why && !nobody) actions.push({ label: "Finish it", path: "/pickup", body: { cwd: x.cwd, tool: x.tool, session: String(x.sessionId) } });
    // A folder that isn't a git project yet (found reading the README as a desktop-app user): why, in one sentence,
    // and two ways: Set it up, with what it commits shown first, or the same commands to copy.
    const setup = x.noGit ? gitSetupPart(x) : null;
    if (setup?.can) actions.push({ label: "Set it up", path: "/git-setup", body: { cwd: x.cwd, files: x.gitSetup.files, leftOut: (x.gitSetup.leftOut ?? []).map((l) => l.path) } });
    actions.push({ label: "Not now", path: "/dismiss", body: { session: `${x.tool}|${x.sessionId}` } });
    out.push({ kind: "stopped", title: `${name} stopped at its limit in ${place}`, line: [x.ask ? quoted(x.ask) : null, x.note].filter(Boolean).join(" ") || null, until: x.until ?? null, why: setup ? NEEDS_GIT : x.why ?? null, at: x.at ?? null, headline: x.why ? `${name} stopped at its limit in ${place}.` : nobody ? `${name} stopped at its limit in ${place}. No other agent can take over: ${nobody}.` : `${name} stopped at its limit in ${place}. Another agent can finish it.`, actions,
      ...(setup ? { gitSetup: setup.part, commands: setup.commands } : {}) });
  }
  for (const h of report.handOvers ?? []) {
    const name = agentName(h.tool);
    const pct = Number.isFinite(h.usedPercent) ? `${Math.round(h.usedPercent)}% of its ${windowLabel(h.window)} limit` : "near its limit";
    out.push({ kind: "hand-over", title: `${name} is at ${pct} in ${folder(h.cwd)}`, line: h.resetsAt ? `The limit resets at ${clock.time(h.resetsAt)}.` : null, at: null, headline: `${name} is close to its limit in ${folder(h.cwd)}. It can hand its task over now.`, actions: [{ label: "Hand over now", path: "/hand-over", body: { id: h.id } }] });
  }
  for (const r of report.relays ?? []) {
    if (r.phase !== "interrupted" || r.dismissed) continue;
    out.push({ kind: "interrupted", title: `${quoted(r.goal)} was interrupted`, line: r.project ?? null, at: r.startedAt ?? null, headline: `${quoted(r.goal)} was interrupted${where(r)}. It can carry on where it stopped.`, actions: [{ label: "Resume", path: "/resume", body: { project: r.path, id: String(r.ref) } }, { label: "Dismiss", path: "/dismiss", body: { project: r.path, id: String(r.ref) } }] });
  }
  for (const r of report.finished ?? []) {
    if (r.dismissed || r.status === "done" || now - (r.endedAt ?? 0) > 7 * 24 * H) continue;
    if (r.question) { // ready, with a question (D-355): not a failure
      const words = questionWords(r.question), at = { project: r.path, id: String(r.ref) };
      out.push({ kind: "question", title: `${quoted(r.goal)} is ready, with a question`, line: `${words[0].toUpperCase()}${words.slice(1)}.`, changes: r.question.changes ?? [], more: r.question.more || 0, command: r.question.command ?? null, at: r.endedAt ?? null,
        headline: `${quoted(r.goal)} is ready, with a question: ${words}.`,
        actions: [{ label: "Accept the changes", path: "/answer", body: { ...at, answer: "accept" } }],
        // Not this way, in the person's own words (D-365): the box takes the button's place.
        words: { path: "/answer", body: { ...at, answer: "refuse" }, label: "Not this way", about: quoted(r.goal), run: r.endedAt ?? null } });
      continue;
    }
    // A reason written for the app first (D-358); an older relay's log line only as its first sentence, cut at a word.
    const plain = plainWhy(r) ?? (r.why || null);
    const why = plain ?? (sentence(r.unavailable ?? r.summary, 160) || sentence(r.verification?.problems?.[0], 160) || "the reason wasn't recorded");
    const line = plain && r.branch ? "What it did so far is saved in git, separately from your own work." : why;
    out.push({ kind: "failed", title: `${quoted(r.goal)} couldn't be finished`, line, at: r.endedAt ?? null, headline: `${quoted(r.goal)} couldn't be finished: ${why}${/[….!?]$/.test(why) ? "" : "."}`, actions: [{ label: "Dismiss", path: "/dismiss", body: { project: r.path, id: String(r.ref) } }] });
  }
  return [...first, ...out];
}

// A branch name with nothing a shell would act on: letters, digits and . _ / - + @ only, and not starting with -.
const PLAIN_BRANCH = /^(?!-)[\w./+@-]+$/;

const NEEDS_GIT = "cli-baton keeps each step of the work in git, apart from your own, so this folder has to be a git project first. Nothing leaves your computer.";
/** Where Git comes from on each system (win32, darwin, linux); this file also runs in the page, so it is told which. */
export function gitLink(system) {
  if (system === "darwin") return { label: "Get Git for a Mac", url: "https://git-scm.com/install/mac" };
  if (system === "win32") return { label: "Get Git for Windows", url: "https://git-scm.com/install/windows" };
  return { label: "Get Git", url: "https://git-scm.com/downloads" };
}
const GET_GIT = gitLink("win32");
const sizeWords = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} bytes`);
/** What "Set it up" would commit, and the commands that do it by hand: { can, part, commands }. */
function gitSetupPart(x) {
  const p = x.gitSetup ?? null, dir = x.cwd;
  // Looked at in the background: until then, the page says so.
  if (!p) return { can: false, part: { refuse: null, summary: "Looking at what the folder holds…", leftOut: [], gitignore: null, link: null }, commands: [] };
  const n = Number(p.files) || 0;
  const part = {
    refuse: p.refuse ?? null,
    summary: p.refuse ? null : `Set it up makes it a git project and saves its ${n} file${n === 1 ? "" : "s"} (${sizeWords(p.bytes ?? 0)}) in it as the first step.`,
    leftOut: p.refuse ? [] : [...(p.leftOut ?? []).map((l) => `${l.path}: ${l.why}`), ...(p.leftOutMore ? [`and ${p.leftOutMore} more`] : [])],
    gitignore: !p.refuse && p.gitignore ? "A .gitignore file is added that names what is left out." : null,
    link: p.git === false ? p.getGit ?? GET_GIT : null
  };
  // The same by hand, only where it is the same: nothing left out (`git add -A` would take a secret the button leaves
  // out), a folder name that can't do anything in a shell, and a folder that can be one project.
  const plainDir = typeof dir === "string" && !/["$`%!;&|<>\r\n]/.test(dir);
  const commands = !p.refuse && plainDir && !(p.leftOut ?? []).length && !p.leftOutMore ? ["init", "add -A", "commit -m start"].map((c, i) => ({ label: ["Make it a git project", "Take its files", "The first commit"][i], command: `git -C "${dir}" ${c}` })) : [];
  return { can: !p.refuse && p.git !== false, part, commands };
}

function finishedList(report, now, clock) {
  const when = (t) => (clock.when ? clock.when(t, now) : clock.time(t));
  return (report.finished ?? []).filter((r) => r.status === "done" && !r.dismissed).map((r) => {
    const tests = testsWords(r.tests);
    const actions = [];
    // Offered only where it can work, and followed: opening, then the link or the reason (found by hand).
    const open = r.merged === false && !r.pr && r.branch;
    // Keep it puts the work into the branch it was for, and Undo it takes exactly that back out (D-362).
    if (r.merged === false && r.branch && r.merge?.into && r.path && !r.halfway) actions.push({ label: "Keep it", path: "/keep", body: { project: r.path, id: String(r.ref), ...(r.changed?.tip ? { tip: r.changed.tip } : {}) } });
    // Once kept: the folder first, and Undo as the quiet one beside it.
    if (r.kept && r.merged !== false && r.path && !r.halfway) actions.push({ label: "Open the folder", path: "/open-folder", body: { project: r.path } }, { label: "Undo it", path: "/undo", body: { project: r.path, id: String(r.ref) } });
    if (open && r.prReady !== false && !r.prOpening) actions.push({ label: r.prProblem ? "Try the pull request again" : "Open a pull request", path: "/pr", body: { project: r.path, id: String(r.ref) } });
    if (open && r.path) actions.push({ label: "Open the folder", path: "/open-folder", body: { project: r.path } });
    actions.push({ label: "Dismiss", path: "/dismiss", body: { project: r.path, id: String(r.ref) } });
    const left = r.stopped?.left ?? [];
    const prState = r.halfway ? `${r.kept ? "Undo it" : "Keep it"} is under way. If this stays, close cli-baton and start it again: it is finished or put back then, and nothing of yours is changed.`
      : left.length ? `${r.stopped.what === "undo" ? "Undo it" : "Keep it"} stopped halfway. ${left.slice(0, 3).join(", ")}${left.length > 3 ? ` and ${left.length - 3} more` : ""} changed since, so ${left.length === 1 ? "it was" : "they were"} left as ${left.length === 1 ? "it is" : "they are"}. Look at ${left.length === 1 ? "it" : "them"} before you press ${r.stopped.what === "undo" ? "Undo it" : "Keep it"} again.`
      : !open ? null : r.prOpening ? "Opening the pull request…" : r.prProblem ? `No pull request: ${String(r.prProblem).replace(/[.\s]+$/, "")}.` : null;
    // How to look at the work and keep it, for copying (the branch and folder come from cli-baton's own record).
    // Offered only when the names can't do anything in a shell, since they are copied and run as they are.
    const dir = r.repo ?? r.path, into = r.merge?.into;
    const plain = open && dir && into && PLAIN_BRANCH.test(r.branch) && PLAIN_BRANCH.test(into) && !/["$`%!;&|<>\r\n]/.test(dir);
    const commands = plain ? [
      { label: "Look at the changes", command: `git -C "${dir}" diff ${into}...${r.branch}` },
      ...(r.checkedOut && r.checkedOut !== into ? [{ label: `Go to ${into} first`, command: `git -C "${dir}" switch ${into}` }] : []),
      { label: `Keep the work, in ${into}`, command: `git -C "${dir}" merge ${r.branch}` }
    ] : [];
    return {
      title: oneLine(r.goal) || "A task", card: r.kept && r.merged !== false ? `${quoted(r.goal)} is in ${r.kept.into}` : `${quoted(r.goal)} ${isVerified(r) ? "is ready" : "is done, not fully checked"}`, project: r.project ?? null, at: r.endedAt ?? null, tests, verified: isVerified(r), branch: r.branch ?? null, into: r.merge?.into ?? null,
      words: r.path && r.ref != null ? { path: "/correct", body: { project: r.path, id: String(r.ref) }, label: "Not this way", about: quoted(r.goal), run: r.endedAt ?? null } : null,
      source: r.path && r.ref != null ? { project: r.path, id: String(r.ref) } : null, merged: r.merged ?? null, kept: r.kept ? { into: r.kept.into, at: r.kept.at } : null, pr: /^https:\/\/[^\s"'<>]+$/.test(String(r.pr ?? "")) ? r.pr : null, checks: r.verification?.checks ?? [], problems: r.verification?.problems ?? [], asked: r.asked ?? [],
      prWhy: open ? r.prWhy ?? null : null, prState, changed: open ? r.changed ?? null : null, commands,
      line: r.kept && r.merged !== false ? [`In ${r.kept.into}${Number.isFinite(r.kept.at) ? ` since ${when(r.kept.at)}` : ""}`, r.project, tests].filter(Boolean).join(", ") : [r.project, r.endedAt ? when(r.endedAt) : null, tests].filter(Boolean).join(", "), actions
    };
  });
}

/** The span of time the line covers and what is on it: agents' turns, waits, and moments worth a mark. */
export function timeline(report, { now = report.at ?? Date.now(), clock = localClock } = {}) {
  const agents = report.agents ?? [];
  const spans = [], marks = [];
  // A dismissed task leaves the lists, not the timeline: what ran, ran (found by hand).
  for (const r of [...(report.relays ?? []), ...(report.finished ?? [])]) {
    for (const s of r.spans ?? []) {
      if (!Number.isFinite(s.from) || !Number.isFinite(s.to) || s.to < s.from) continue;
      spans.push({ from: s.from, to: s.to, wait: Boolean(s.wait), ready: Boolean(s.ready), noTests: Boolean(s.noTests), live: Boolean(s.live), agent: s.agent ?? null, name: s.wait ? "Waiting for a reset" : s.ready ? "Getting ready" : agentName(s.agent, agents), goal: r.goal ?? null, project: r.project ?? null });
    }
    if (r.phase === "finished" && Number.isFinite(r.endedAt)) {
      const tests = testsWords(r.tests);
      marks.push({ at: r.endedAt, kind: r.status === "done" ? "done" : "failed", text: r.status === "done" ? `${quoted(r.goal)} was finished${where(r)}.${tests ? ` ${tests}.` : ""}` : `${quoted(r.goal)} couldn't be finished${where(r)}.` });
    }
  }
  for (const x of report.stopped ?? []) if (Number.isFinite(x.at)) marks.push({ at: x.at, kind: "limit", text: `${agentName(x.tool)} stopped at its limit in ${folder(x.cwd)}.` });
  // Turns of the same agent on the same task that follow each other are one bar (found by hand: short bars side by side).
  spans.sort((a, b) => a.from - b.from);
  for (let i = spans.length - 1; i > 0; i--) {
    const a = spans[i - 1], b = spans[i];
    if (!a.wait && !b.wait && !a.ready && !b.ready && !a.live && a.agent === b.agent && a.goal === b.goal && a.project === b.project && b.from - a.to <= 2 * M && b.from >= a.from) { a.to = Math.max(a.to, b.to); a.live = a.live || b.live; spans.splice(i, 1); }
  }
  const back = now - 48 * H;
  const seen = spans.filter((s) => s.to >= back), ms = marks.filter((m) => m.at >= back && m.at <= now + H);
  const out = { now, spans: seen, marks: ms, ticks: [], empty: null };
  if (!seen.length && !ms.length) {
    Object.assign(out, { from: now - 8 * H, to: now, empty: "Nothing ran in the last 8 hours." });
  } else {
    const lo = Math.max(back, Math.min(...seen.map((s) => s.from), ...ms.map((m) => m.at)));
    const hi = Math.max(now, ...seen.map((s) => s.to));
    const pad = Math.max(M, (hi - lo) * 0.04);
    Object.assign(out, { from: lo - pad, to: hi === now ? now : hi + pad });
  }
  out.ticks = ticks(out.from, out.to, clock);
  return out;
}

const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440].map((m) => m * M);
/** Labelled ticks at round times: about six to ten across, a day's name at midnight. */
function ticks(from, to, clock) {
  const step = STEPS.find((s) => (to - from) / s <= 10) ?? 1440 * M;
  const midnight = new Date(from); midnight.setHours(0, 0, 0, 0);
  const out = [];
  // Every tick of half an hour is named; of a longer time, those a round number of minutes apart, at most five or so.
  const named = to - from <= 30 * M ? 1 : [15, 20, 30].find((n) => (n * M) % step === 0 && (to - from) / (n * M) <= 5) ?? 60;
  for (let t = midnight.getTime() + Math.ceil((from - midnight.getTime()) / step) * step; t <= to; t += step) {
    const d = new Date(t), atMidnight = d.getHours() === 0 && d.getMinutes() === 0;
    out.push({ at: t, major: step >= H || d.getMinutes() % named === 0, label: atMidnight && step >= H ? clock.day(t) : step >= H ? clock.hour(t) : clock.time(t) });
  }
  return out;
}

/**
 * The app's whole screen as data. `offline`: cli-baton didn't answer, so nothing from an older
 * report is shown as current.
 */
export function appView(report, { now = report?.at ?? Date.now(), clock = localClock, offline = false } = {}) {
  if (offline || !report) {
    return { mood: "offline", now, headline: "cli-baton isn't answering. It may still be starting, or it stopped. If this stays, close cli-baton and open it again.", detail: null, needs: [], finished: [], dismissed: [], finishedEmpty: null, agents: [], paused: false, timeline: { now, from: now - 8 * H, to: now, spans: [], marks: [], ticks: ticks(now - 8 * H, now, clock), empty: "Nothing to show until cli-baton answers." } };
  }
  const running = (report.relays ?? []).filter((r) => r.phase === "running");
  const waiting = (report.relays ?? []).filter((r) => r.phase === "waiting");
  const busy = new Set(running.map((r) => (report.agents ?? []).find((a) => a.target === r.agent)?.adapter ?? r.agent).filter(Boolean));
  const agents = agentRows(report, now, clock, busy);
  const needs = needsList(report, now, clock, agents);
  const finished = finishedList(report, now, clock);
  const line = timeline(report, { now, clock });
  // Dismissed tasks, to bring back (found by hand: Dismiss couldn't be undone, and the page then said "Nothing finished yet").
  const dismissed = (report.finished ?? []).filter((r) => r.dismissed && r.ref != null && now - (r.endedAt ?? 0) < 7 * 24 * H)
    .map((r) => ({ title: oneLine(r.goal) || "A task", line: [r.project, r.endedAt ? clock.time(r.endedAt) : null].filter(Boolean).join(", "), actions: [{ label: "Bring back", path: "/dismiss", body: { project: r.path, id: String(r.ref), undo: true } }] }));
  const finishedEmpty = finished.length ? null : dismissed.length ? `Nothing new here. ${dismissed.length === 1 ? "1 task you dismissed is" : `${dismissed.length} tasks you dismissed are`} under Show dismissed.` : NOTHING_FINISHED;
  const view = { now, needs, finished, dismissed, finishedEmpty, agents, timeline: line, paused: Boolean(report.paused), detail: null };
  const ready = agents.filter((a) => a.state === "ready" || a.state === "working").map((a) => a.name);
  const act = needs.find((n) => n.kind !== "failed"), failed = needs.find((n) => n.kind === "failed");
  const freshDone = (report.finished ?? []).filter((r) => r.status === "done" && !r.dismissed && now - (r.endedAt ?? 0) < 24 * H).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];

  if (report.paused) {
    view.mood = "paused"; view.headline = `cli-baton is paused since ${clock.time(report.paused)}. Nothing starts until you resume.`;
  } else if (act) {
    view.mood = "needs-you"; view.headline = act.headline; view.detail = act.why ?? null;
  } else if (running.length) {
    const r = running[0], tests = testsWords(r.tests), turn = (r.turns ?? 0) + (r.agent ? 1 : 0);
    view.mood = "running";
    view.headline = r.checkingBy ? `${agentName(r.checkingBy, report.agents)} is checking the work on ${quoted(r.goal)}${where(r)}.` : `${r.agent ? agentName(r.agent, report.agents) : "cli-baton"} is working on ${quoted(r.goal)}${where(r)}.`;
    const prep = r.preparing === "tests" ? "Getting ready: the project's tests run once before the work starts." : r.preparing ? "Getting ready." : null;
    const live = r.checkingBy ? null : nowWords(r.live, now, { turn });
    view.live = live;
    // Short lines (D-364), each on its own: what it is on, the tests, the time; then the rest.
    view.detailLines = [prep ? { text: prep } : null, ...(live?.lines ?? (turn && !r.checkingBy ? [{ text: `Turn ${turn}` }] : [])), !live?.lines?.some((l) => /tests? pass/.test(l.text)) && tests ? { text: `${tests} so far` } : null,
      running.length > 1 ? { text: `${running.length - 1} more ${running.length === 2 ? "task is" : "tasks are"} running too` } : null].filter(Boolean);
    view.detail = view.detailLines.map((l) => l.text.replace(/[.]?$/, ".")).join(" ") || null;
  } else if (waiting.length) {
    const r = waiting[0];
    view.mood = "waiting";
    const cut = agents.some((a) => a.state === "resting") && !agents.some((a) => a.state === "limit");
    view.headline = `${cut ? "No agent can be reached just now" : "Every agent is at its limit"}. ${quoted(r.goal)} carries on ${r.waitingUntil ? `at ${resetAt(clock, r.waitingUntil, now)}` : cut ? "once one answers" : "when a limit resets; the time isn't known yet"}.`;
  } else if (failed) {
    view.mood = "failed"; view.headline = failed.headline;
  } else if (freshDone) {
    const tests = testsWords(freshDone.tests);
    view.mood = "finished";
    view.headline = `${quoted(freshDone.goal)} is done${isVerified(freshDone) ? " and checked" : ", but it wasn't fully checked"}.${tests ? ` ${tests}.` : ""}`;
  } else if (report.firstVisit) {
    view.mood = "first"; view.headline = "Nothing has happened yet. Work as usual: when one of your agents stops at its limit, it shows here.";
  } else if (agents.some((a) => a.state === "limit")) {
    const limited = agents.filter((a) => a.state === "limit");
    view.mood = "limit";
    const nobody = limited.length === 1 ? nobodyElse(agents, limited[0].adapter) : null;
    view.headline = limited.map((a) => `${a.name} is at its limit${a.until ? ` until ${resetAt(clock, a.until, now)}` : ""}.`).join(" ") + (ready.length ? ` ${andList(ready)} ${isAre(ready)} ready.` : nobody ? ` No other agent can take over: ${nobody}.` : " No agent can work until a limit resets.");
  } else {
    view.mood = "idle";
    view.headline = agents.length ? `Nothing is running.${ready.length ? ` ${andList(ready)} ${isAre(ready)} ready.` : " No agent is ready to work."}` : "Nothing is running, and no coding agent was found.";
  }
  return view;
}

/** What the lens shows at a moment `t`: its time and one sentence, from the timeline only. */
export function momentAt(view, t, { clock = localClock } = {}) {
  const line = view.timeline, now = view.now;
  const time = clock.time(t);
  if (Math.abs(t - now) < M) return { at: t, time, sentence: view.headline };
  const near = Math.max(2 * M, (line.to - line.from) * 0.01);
  const mark = (line.marks ?? []).filter((m) => Math.abs(m.at - t) <= near).sort((a, b) => Math.abs(a.at - t) - Math.abs(b.at - t))[0];
  if (mark) return { at: t, time, sentence: mark.text };
  const on = (line.spans ?? []).filter((s) => s.from <= t && t <= s.to).sort((a, b) => Number(a.wait) - Number(b.wait) || b.from - a.from)[0];
  if (!on) return { at: t, time, sentence: t > now ? "This hasn't happened yet." : "Nothing was running." };
  if (on.wait) return { at: t, time, sentence: `Every agent was at its limit, waiting for the reset at ${clock.time(on.to)}.` };
  if (on.ready) return { at: t, time, sentence: `cli-baton was getting ready for ${quoted(on.goal)}${on.project ? ` in ${on.project}` : ""}${on.noTests ? "." : ": the project's tests ran once first."}` };
  return { at: t, time, sentence: `${on.name} ${t > now ? "will be" : "was"} working on ${quoted(on.goal)}${on.project ? ` in ${on.project}` : ""}.` };
}

/**
 * The app's own words for the settings it shows (D-330): one plain sentence each, no command names.
 * The command line keeps its own, fuller help (settings.js); the values are the same.
 */
const SETTING_WORDS = {
  takeover: { label: "Finish it by itself at a limit", help: "When one of your agents stops at its limit, another one finishes the task." },
  "use-leftover": { label: "Use leftover usage", help: "Tasks you saved for later run on usage that would otherwise go unused." },
  screenshot: { label: "Pictures when done", help: "A finished task comes with pictures of the page it changed." },
  "hand-over": { label: "Hand over before the limit", help: "When an agent is nearly out of usage, its task can move to another one before it is cut off.", choices: { off: "Off", ask: "Ask me", auto: "By itself" } },
  permissions: { label: "What agents may do alone", help: "How much an agent may run on its own while nobody watches.", choices: { safe: "Edits and tests", auto: "Agent checks itself", full: "Anything" } },
  "keep-awake": { label: "Keep the computer awake", help: "While an agent works, the computer doesn't go to sleep by itself.", choices: { on: "Yes", "plugged-in": "When plugged in", off: "No" } }
};
/** The Finished page with nothing on it. */
export const NOTHING_FINISHED = "Nothing finished yet. Finished work shows here, ready to look at.";

/**
 * What went wrong when cli-baton answered with an error, in plain words for the two causes people can act on:
 * a full drive, and a file another program holds (often antivirus). Anything else is said as it came.
 */
export function plainError(message, system = "win32") {
  const m = String(message ?? "");
  if (/\bENOSPC\b/.test(m)) return "The drive is full, so cli-baton couldn't save that. Free some space, then try again.";
  // A Mac keeps an app out of Documents, the Desktop, Downloads and iCloud Drive until the person allows it.
  if (system === "darwin" && /\bEPERM\b|Operation not permitted/i.test(m)) return "macOS doesn't let cli-baton into that folder. To allow it: System Settings → Privacy & Security → Files and Folders, then cli-baton.";
  if (/\b(EBUSY|EPERM)\b/.test(m)) return "Another program is using one of cli-baton's files, often antivirus checking it. Try again in a moment.";
  return m;
}

/** The app's label, sentence and choice names for a setting, or null for one it doesn't show. */
export function settingWords(name) { return SETTING_WORDS[name] ?? null; }

// Where each agent comes from, for someone who never opens a terminal (D-334). The Claude and Codex desktop
// apps carry a copy of their command-line tool that cli-baton finds (D-262); Antigravity's app and Gemini
// CLI don't, so their lines say where the tool itself is.
const INSTALL = {
  claude: { label: "Get the Claude app", url: "https://claude.com/download", line: "The Claude app brings it: install the app, sign in and open Code once, then check again." },
  codex: { label: "Get the Codex app", url: "https://learn.chatgpt.com/docs/windows/windows-app", line: "The Codex app brings it: install the app and sign in, then check again." },
  "codex-darwin": { label: "Get the Codex app", url: "https://chatgpt.com/codex", line: "The Codex app brings it: install the app and sign in, then check again." },
  "gemini-cli": { label: "How to install it", url: "https://www.geminicli.com/docs/get-started/installation", line: "Gemini CLI is for work accounts with Gemini Code Assist and needs Node.js; its page shows how to install it. A personal Google account uses Antigravity instead." },
  agy: { label: "How to install it", url: "https://antigravity.google/docs/install/", line: "The Antigravity app alone isn't enough: its page shows how to install the Antigravity CLI. Then sign in and check again." }
};

/**
 * The first start (D-333) from /setup.json: each agent found or not, signed in or not, git (with where to get it
 * on the system it says it runs on, D-382), and a
 * sentence on where that leaves you. Links go to each agent's own install page; no command to paste.
 */
// The agents a newcomer gets most easily (their own apps bring them), and Antigravity, whose app alone isn't
// enough: shown even when they aren't installed, with where to get them. Any other agent has a row when it is on
// the computer, signed in or not, and is named in one line when it isn't (D-399).
const EASIEST = ["claude", "codex", "agy"];
const orList = (xs) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`);
// Installed, but given work only once it is added on the Agents page: OpenCode runs any provider's models.
const ADDED_FIRST = new Set(["opencode", "pi"]);

export function firstStart(setup) {
  const all = setup?.agents ?? [];
  const shown = all.filter((d) => d.found || EASIEST.includes(d.adapter));
  const others = all.filter((d) => !shown.includes(d)).map((d) => agentName(d.adapter));
  const agents = shown.map((d) => {
    const name = agentName(d.adapter);
    if (d.found && ADDED_FIRST.has(d.adapter)) return d.added
      ? { name, adapter: d.adapter, state: "ready", line: "Installed, and it gets tasks.", link: null }
      : { name, adapter: d.adapter, state: "add", line: "Installed. It gets tasks once you add it on the Agents page.", link: null };
    if (!d.found) {
      const how = INSTALL[`${d.adapter}-${setup?.system}`] ?? INSTALL[d.adapter];
      return { name, adapter: d.adapter, state: "missing", line: `Not on this computer. ${how?.line ?? "Install it, sign in, then check again."}`, link: how ? { label: how.label, url: how.url } : null };
    }
    if (d.signedIn === false) return { name, adapter: d.adapter, state: "signed-out", line: `Installed, not signed in. Open ${name} and sign in, then check again.`, link: null };
    if (d.signedIn === true) return { name, adapter: d.adapter, state: "ready", line: "Installed and signed in.", link: null };
    return { name, adapter: d.adapter, state: "unknown", line: "Installed. Whether it is signed in couldn't be read: open it and check that you are signed in.", link: null };
  });
  const ready = agents.filter((a) => a.state === "ready" || a.state === "unknown").length;
  const git = setup?.git === false ? { line: "Git isn't on this computer. cli-baton keeps every step of the work in it, apart from your own, so it is needed.", link: gitLink(setup?.system ?? "win32") } : null;
  const toAdd = agents.filter((a) => a.state === "add").map((a) => a.name);
  const noticed = agents.filter((a) => ["ready", "unknown", "add"].includes(a.state)).map((a) => a.name);
  const summary = !ready && toAdd.length ? `${andList(toAdd)} ${isAre(toAdd)} installed. Add ${toAdd.length === 1 ? "it" : "them"} on the Agents page, and cli-baton gives ${toAdd.length === 1 ? "it" : "them"} tasks.`
    : !ready ? "No agent is ready yet. Install one of these and sign in, then check again."
    : ready === 1 && toAdd.length ? `One agent is ready. Add ${andList(toAdd)} on the Agents page too, then one can finish the work when another is at its limit.`
    : ready === 1 ? "One agent is ready. With a second one, cli-baton can finish the work when the first is at its limit."
    : git ? "Your agents are ready. Install Git too, then cli-baton can start."
    : `You're ready. When ${orList(noticed)} stops at its limit, cli-baton notices.`;
  const takeover = Boolean(setup?.takeover);
  const takeoverLine = `${settingWords("takeover").help}${takeover ? "" : " Off until you turn it on."}`;
  const also = others.length ? `cli-baton also works with ${andList(others)}.` : null;
  return { agents, also, git, summary, ready: ready > 0 && !git, takeover, takeoverLine };
}
