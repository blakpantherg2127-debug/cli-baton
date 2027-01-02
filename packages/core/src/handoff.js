// Structured handoff between backends. The skeleton is deterministic (no model call): it pulls
// decisions, facts, done/open items, the next step and key files out of the transcript, applies
// explicit notes verbatim, and drops earlier items that a later sentence supersedes
// ("actually use Postgres 17"). Model enrichment can only add to it (mergeHandoff).

import { PICTURE_ONLY } from "./spec.js";

export const SECTION_ORDER = ["decisions", "facts", "done", "open", "files"];
const CAPS = { decisions: 30, facts: 50, done: 25, open: 15, files: 30 };
const MAX_ITEM = 320;
// What the user asked for is the spec: their sentences may run longer before being clipped, so a
// list of required keys or steps survives whole.
const MAX_USER_ITEM = 900;

export const RE = {
  decision: /\b(?:decided|decision|we(?:'ll| will| should) (?:use|go with|keep|stick with|adopt|migrate)|let'?s (?:use|go with)|(?:chose|choose|chosen)\b|going with|settled on|switch(?:ed|ing)? to|instead of|prefer|agreed|use \S+ instead|the plan is)\b/i,
  strongDecision: /\b(?:decided|decision|chose|chosen|settled on|agreed|the plan is)\b/i,
  constraint: /\b(?:must(?: not)?|never|always|don'?t|do not|cannot|can'?t|require[sd]?|requirements?|deadline|no more than|at most|at least \d|maximum|minimum)\b/i,
  done: /\b(?:done|completed|finished|implemented|fixed|added|created|merged|migrated|wrote|written|updated|removed|deployed|passing|passes|pushed|opened|rebased|committed)\b/i,
  // A sentence that reports work and says part of it isn't finished ("Added the flag; the tests are
  // still to write."): the step is open, not done (found running the beta guide).
  unfinished: /\b(?:still (?:to|needs?|has to|have to|missing|left|failing|fails)|yet to|not yet|left to (?:do|write|add|fix|test)|half[- ]done|partially)\b/i,
  open: /\b(?:todo|to-do|open question|unclear|not sure|tbd|undecided|blocked on|still need to decide|need(?:s)? (?:a|to make a) decision)\b/i,
  next: /\b(?:next(?: step)?(?: is\b|:)|then we\b|after that\b|now (?:we|i) (?:will|should|need to)\b|plan:|the next thing\b)/i,
  supersede: /\b(?:actually|instead|change of plan|no longer|scratch that|correction|switch(?:ed|ing)? to|rather than|not .{1,40} any ?more|update:|changed to|moved to|replace[sd]? .{1,40} with)\b/i,
  // A short step order ("Do q1 and q2 now.", "Now do step 3.", "Continue the task.") moves the work
  // along; it is not a standing fact or constraint.
  step: /^(?:(?:ok(?:ay)?|now|next|then|please|great|thanks),?\s+)*(?:do|continue|proceed|go ahead(?: and)?|start|finish|keep going|move on to)\b[^.!?]{0,60}[.!]?$/i,
  // An assistant sentence that hands the turn back to the user (an offer, a question, a lead-in to
  // a list) records nothing about the task. Found on real Claude Code logs.
  chatter: /(?::\s*$|\b(?:if you(?:'d| would)? (?:like|want|prefer)|let me know|tell me (?:if|whether|when|which)|do you want|want me to|shall i|should i)\b)/i,
  // A vendor's usage-limit message ("You've hit your 5-hour limit · resets 10pm"): the agent
  // stopped here. It is not a fact about the task (seen in a real Claude Code session).
  // Antigravity's wording too (D-216, found for real: "Please upgrade your subscription to increase your
  // limits. Resets in 108h51m28s." was handed over as the work in progress).
  limit: /\b(?:(?:hit|reached|exceeded) (?:your |the )?(?:\S+ )?(?:usage |session |weekly |daily |rate )?limit|usage limit|quota (?:exceeded|reached)|rate.?limited|upgrade your (?:subscription|plan) to (?:increase|raise|get more)|resets in \d+h[\dms ]*)/i,
  // An agent narrating what it is about to do ("Checking …", "Now the form.", "Server is up.").
  // Useful as "what was in progress", never as a decision or a fact.
  narration: /^(?:(?:(?:instead|so|ok(?:ay)?|then|now|first|next|right|alright|actually),?\s+)?(?:I'?ll|I will|I'm going to|let me)\b|goal:|[A-Z][a-z]+ing\b(?! (?:works|passes|is|was|are|were|fails)\b)|.*\bnext\.$|(?:(?:ok(?:ay)?|good|great|done|so)[,.!]?\s+)?(?:now|next|then|first|still|also|again|checking|reading|looking|going|filling|signing|switching|testing|restarting|running|trying|retrying|opening|clicking|writing|adding|building|wiring|porting|making|doing|starting|continuing|resuming|pausing|waiting|creating|updating|fixing|moving|re-?checking|verifying|confirming|registering|installing|loading|fetching|searching|submitting|investigating|re-?running|working|pinpointing|mapping|preparing|choosing|selecting|previewing)\b)/i,
  // Long sessions are full of lines that report how the work is going rather than what holds (D-162):
  // a test run's counts, something still running or waiting, a markdown table's rows. Seen for real:
  // "| #119 | worktree removal … | 7 pass, Windows running |", "All seven PRs are waiting on CI".
  status: /^(?:(?:run|attempt|try|round|loop|pass|iteration) \d+\b|.*\b(?:still (?:running|waiting|pending|queued|in progress)|(?:is|are) (?:waiting|running|pending|queued) (?:on|for)\b|waiting (?:on|for) (?:ci|checks?|the (?:\S+ )?(?:job|run|build|checks?)))\b)/i,
  tableRow: /^\|.*\|$/,
  // The agent saying back what the user asked ("You asked me to speed it up.", "You want X."): the
  // user's own message is in the handoff already.
  echo: /^(?:so,?\s+)?you(?:'d| would)? (?:want|wanted|asked|said|need|like|mean|meant)\b/i,
  // A request to do something now ("Fix #121 and push.", "Open the PR.", "Find out why and fix it."):
  // the work, not a lasting fact. A lasting instruction ("Keep the Node 22 job", "Never …") is not one.
  request: /^(?:(?:and|so|then|ok(?:ay)?|great|thanks|cool|yes|also|now|please|right),?\s+)*(?:please\s+)?(?:fix|write|open|look(?: at| into)?|try|find(?: out)?|merge|push|finish|continue|go(?: ahead)?|handle|implement|start|plan|check|review|run|make|create|build|add|get|do|show|send|ship|test|debug|investigate|update|refactor|clean up|figure out|work on|deal with)\b/i,
  // A short remark about the line before ("That matches the CI rate.", "That looks good.").
  remark: /^(?:that|this|it|which)(?:'s| is| was| looks| matches| seems| sounds| works| makes)\b/i,
  number: /\d/,
  ident: /`[^`]+`|\b[A-Z][a-zA-Z0-9]*[A-Z0-9][a-zA-Z0-9]*\b|\b\w+_\w+\b/,
  file: /(?:^|[\s`'"(])((?:\.{0,2}\/)?(?:[\w@.-]+\/)+[\w@.-]+\.[A-Za-z0-9]{1,8}|[\w@-]+\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|kt|rb|php|cs|cpp|c|h|sql|md|json|ya?ml|toml|ini|css|scss|html|sh|ps1|bat|env|lock|proto|graphql|tf))(?=$|[\s`'"),:;.])/g
};
// Words that signal a correction say nothing about its topic, so they never anchor one.
const CUE_WORDS = new Set("actually change changed changes plan correction update updated scratch instead rather switch switched switching moved replace replaced replaces longer anymore decision decided noted confirm confirmed".split(" "));
// Units name a magnitude, not a topic: "800 MB" and "a 1 MB buffer" are about different things.
const UNITS = new Set("kb mb gb tb pb kib mib gib ms sec secs min mins hr hrs px pt em rem usd eur gbp rpm rps qps".split(" "));
const STOP = new Set("about after again against because before being below between could doing during each from further having here into itself just more most other ought ours over same should some such than that their them then there these they this those through under until very were what when where which while whom with would your yours also will shall must the and for are but not you all any can had her was one our out has him his how its may new now old see two way who did get let put say she too use".split(" "));

export function splitSentences(text) {
  const out = [];
  let fenced = false;
  for (const raw of unwrapLines(String(text ?? "").split(/\r?\n/))) {
    // Fenced code is not prose: its lines are neither facts nor decisions.
    if (/^\s*```/.test(raw)) { fenced = !fenced; continue; }
    if (fenced) continue;
    // Markdown headings label sections; they state nothing. Bold markers are formatting ("__" is left alone: it starts identifiers like __Host-sid).
    if (/^\s*#{1,6}\s/.test(raw)) continue;
    const line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").replace(/\*\*/g, "").trim();
    if (!line) continue;
    for (const s of splitOutsideCode(line)) { const t = s.trim(); if (t.length > 2) out.push(t); }
  }
  return out;
}

/**
 * Splits a line into sentences, never inside inline code (found for real: a goal quoting
 * `- **Active /goal:** "CAN YOU ...".` as an example became two broken requirements).
 */
function splitOutsideCode(line) {
  const spans = [];
  const masked = line.replace(/`[^`\n]+`/g, (m) => `\u0000${spans.push(m) - 1}\u0001`);
  return masked.split(/(?<=[.!?])\s+(?=[A-Z0-9`"'(\[\u0000])/).map((p) => p.replace(/\u0000(\d+)\u0001/g, (_, i) => spans[Number(i)]));
}

// A line that starts a list item, a heading, a table row, a quote or a code fence: never the rest of the line before it.
const BLOCK_START = /^\s*(?:[-*•>|]|\d+[.)]\s|#{1,6}\s|```)/;
// A hard-wrapped line is long, and stops where a sentence doesn't (found for real: a prompt wrapped
// at 90 characters became "Never trust a" and "\"this should help\" claim — …" as two facts).
const WRAP_MIN = 60;

/**
 * Joins hard-wrapped lines back into the lines they were: a long line that doesn't end a sentence
 * runs on into the next one, unless that one starts a block of its own. Code fences are left alone.
 */
export function unwrapLines(lines) {
  const out = [];
  let fenced = false, open = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) { fenced = !fenced; out.push(line); open = false; continue; }
    if (fenced) { out.push(line); continue; }
    if (open && line.trim() && !BLOCK_START.test(line)) out[out.length - 1] = `${out[out.length - 1].trimEnd()} ${line.trim()}`;
    else out.push(line);
    const last = out[out.length - 1];
    open = line.trim().length >= WRAP_MIN && !/[.!?:;]["')\]*]*\s*$/.test(last) && !/^\s*(?:#{1,6}\s|\|)/.test(last);
  }
  return out;
}

// Significant terms used to match a superseding sentence to what it replaces.
export function anchors(sentence) {
  const out = new Set();
  /** Lowercase subject words ("offsite", "buffer"), as opposed to values (names, paths). */
  const topic = new Set();
  // Keep a trailing ":" on a word ("Update:") so the next word is known to start a clause.
  const words = sentence.replace(/[`"'(),;!?]/g, " ").replace(/:(?=\S)/g, " ").split(/\s+/).filter(Boolean);
  words.forEach((w, i) => {
    const bare = w.replace(/[.:]+$/, "");
    if (!bare) return;
    const low = bare.toLowerCase();
    if (STOP.has(low) || CUE_WORDS.has(low) || UNITS.has(low)) return;
    // A capital after "Update:" or a full stop starts a clause; it is not a name.
    const startsClause = i === 0 || /[:.!?]$/.test(words[i - 1]);
    if (/[A-Z]/.test(bare[0]) && !startsClause && bare.length > 1) out.add(low);
    else if (/[_/.]/.test(bare) && bare.length > 3) out.add(low);
    else if (/^[a-z]{5,}$/.test(low) && !RE.supersede.test(low) && !RE.decision.test(low)) { out.add(low); topic.add(low); }
  });
  return Object.assign(out, { topic });
}

/**
 * Shortens text to `max` characters, never in the middle of a word (D-162): it cuts at the last
 * space, or failing that at punctuation inside a long token (a path, a URL), and adds "…".
 */
export function clip(s, max = MAX_ITEM) {
  if (s.length <= max) return s;
  const head = s.slice(0, max - 1);
  let at = head.search(/\s\S*$/);
  if (at < max * 0.5) { const p = Math.max(head.lastIndexOf("/"), head.lastIndexOf("-"), head.lastIndexOf("_"), head.lastIndexOf("."), head.lastIndexOf(",")); if (p > at) at = p + 1; }
  const cut = (at > 0 ? head.slice(0, at) : head).replace(/[\s,;:–—-]+$/, "");
  return `${cut}…`;
}

// A compaction summary: the system turn that opens a session the agent compacted (Claude Code
// writes "This session is being continued from a previous conversation …" with numbered sections).
// Codex's own summary and the stand-in cli-baton rebuilds when it's encrypted (D-176) count too.
const COMPACT_SUMMARY = /^\s*(?:this session is being continued from a previous conversation|summary of (?:the )?(?:earlier|previous) conversation|codex's own summary is encrypted)\b/i;
export const isCompactSummary = (turn) => turn?.role === "system" && COMPACT_SUMMARY.test(String(turn.text ?? ""));

/**
 * The numbered sections of a compaction summary, by lower-case title: "1. Primary Request and
 * Intent:" … "9. Optional Next Step:". Their bodies keep line breaks; bullets are left in.
 */
// The sections Claude Code's compaction summary writes. Real summaries write the titles with or
// without a colon ("1. Primary Request and Intent"), and a section can hold numbered lists of its own,
// so a known title is trusted first (D-156).
const SUMMARY_TITLES = /^[ \t]*(?:\*\*)?(?:#{1,4}\s*)?\d{1,2}\.\s+(primary request(?: and intent)?|key technical concepts|files and code sections|errors? and fix(?:es)?|problem solving|all user messages|pending tasks|current work|optional next step)(?:\*\*)?:?(?:\*\*)?[ \t]*(.*)$/gim;

export function summarySections(text) {
  const out = {};
  const head = /^[ \t]*(?:\*\*)?(?:#{1,4}\s*)?\d{1,2}\.\s+([A-Za-z][A-Za-z ,&/()'-]{2,60}?)(?:\*\*)?:(?:\*\*)?[ \t]*(.*)$/gm;
  const known = [...String(text ?? "").matchAll(SUMMARY_TITLES)];
  const marks = known.length >= 2 ? known : [...String(text ?? "").matchAll(head)];
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].index : String(text).length;
    const body = `${m[2] ?? ""}\n${String(text).slice(m.index + m[0].length, end)}`.trim();
    out[m[1].trim().toLowerCase()] = body;
  });
  return out;
}
/**
 * The ask in a summary's "Primary Request and Intent": a quoted /goal or verbatim request when the
 * summary gives one (seen for real, after a background paragraph), else its first two sentences
 * without a leading bold label ("**Background.**").
 */
function summaryAsk(body) {
  const quoted = /(?:\/goal|verbatim)[^\n"]*(?:\n+\s*>?\s*)?"([^"]{20,})/i.exec(String(body));
  if (quoted) return splitSentences(quoted[1]).slice(0, 2).join(" ");
  const lines = sectionLines(body).map((l) => l.replace(/^\*\*[^*]{1,40}\*\*\s*/, "")).filter(Boolean);
  return splitSentences(lines.join(" ")).slice(0, 2).join(" ");
}
const section = (secs, ...names) => { for (const n of names) for (const [k, v] of Object.entries(secs)) if (k.startsWith(n) && v) return v; return null; };
// Lines of a summary section, without bullets, quotes or code fences.
const sectionLines = (body) => String(body ?? "").split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").replace(/^\s*>\s?/, "").trim()).filter((l) => l.length > 3 && !/^```/.test(l) && !/^[A-Z][^:]{0,40}:$/.test(l));

/**
 * A sentence that is never a decision or a fact, whatever words it has (D-162): a table row, a
 * status line, the agent's echo of the request or a short remark, a request to do something now,
 * and a question (a user's question is a request too).
 */
export function notAFact(s, user) {
  const t = String(s).trim();
  if (RE.tableRow.test(t) || /\?$/.test(t)) return true;
  // An order to do something once (commit, push, merge, deploy, publish, delete, send) is an event, not
  // a standing rule (D-215, found for real: "Commit these changes to main and push to origin." was handed
  // to the next agent as a fact, where it reads as permission to push again).
  // A prohibition ("never push to main") is a standing rule, so it stays.
  // A statement about such an action ("Merge order is #119 first, because …") is a fact too.
  if (user && ONE_TIME_ACTION.test(t) && !/\b(?:never|don'?t|do not|must not|mustn'?t|shouldn'?t|should not|avoid|unless|because)\b/i.test(t) && !/^\W*\w+(?:\s+\w+)?\s+(?:is|are|was|were)\b/i.test(t)) return true;
  if (user) return isRequest(t);
  // A test-run report is a status of that moment, not a lasting fact (D-216).
  return RE.status.test(t) || TEST_STATUS.test(t) || RE.echo.test(t) || (RE.remark.test(t) && t.split(/\s+/).length <= 8) || REAL_NOISE.some((re) => re.test(t));
}

const ONE_TIME_ACTION = /^(?:(?:ok(?:ay)?|now|then|please|go ahead and|can you|could you)[,\s]+)*(?:commit|push|merge|deploy|publish|release|tag|delete|remove|drop|send|email|post|open (?:a )?(?:pr|pull request))\b|\b(?:and|then) (?:push|deploy|publish|release|merge)\b|\bpush (?:it |them |this |these |everything )?to (?:origin|main|master|the remote|github)\b/i;

// Shapes of noise seen on real long sessions that the fixtures lacked (D-165).
const REAL_NOISE = [
  // a plan behind a lead clause: "While CI finishes, I'll start step 4, the final report."
  /^(?:while|meanwhile|before|after|once|when|now that|first|next|then|for now)\b[^.]{0,100},\s*(?:I'?ll|I will|I'm going to|let me)\b/i,
  // CI, checks and pull requests in flight: "CI for #119, with one Windows job left."
  /\b(?:CI|checks?|jobs?|workflow|run)\b[^.]{0,80}\b(?:pending|running|queued|in progress|finishing|left|waiting)\b/i,
  /^\[(?:PR|pull request|issue) #?\d+\]\(https?:\/\/[^)]+\) (?:is|are|was) (?:open|opened|running|testing|pending|green|merged)\b/i,
  // the previous agent's own environment, not the next one's: "this session still can't run any command"
  /\bthis session (?:still )?(?:can'?t|cannot|can not|has no)\b|\bneeds? (?:an )?approvals? (?:that )?this session\b/i,
  // the agent's own tooling: "Shell quoting tripped; switching to the Write tool."
  /\b(?:Write|Edit|Read|Bash|Grep|Glob) tool\b|\bshell quoting\b/i
];
const isRequest = (t) => RE.request.test(t) && !RE.constraint.test(t) && !RE.strongDecision.test(t) && !/\b(?:instead|rather than|because|so that|only)\b/i.test(t) && t.split(/\s+/).length <= 14;

/**
 * A relay's prompt without what cli-baton put around the request: its brief, how to work, and what a
 * stopped agent left. Read as the user's words, they became the handoff's goal ("The test command is
 * …") and its facts (found for real, D-239).
 */
export function usersWords(text) {
  let t = String(text ?? "");
  if (/^## Brief from cli-baton\b/.test(t)) { const i = t.indexOf("\n\n## The task\n"); if (i >= 0) t = t.slice(i + 14); }
  for (const own of ["\n\nWork in this repository until the task is complete. When you are done, ", "\n\n## Already begun\n"]) { const i = t.indexOf(own); if (i > 0) t = t.slice(0, i); }
  // A relay's later prompts are its own words ("Continue the task. `npm test` does not pass yet …"), and
  // the next agent was told they were the user's latest request (found in a rehearsal, D-243). Of a
  // correction, only what the user said counts: it, after the request when the first turn never ended (D-250).
  if (t.startsWith(CORRECTED)) { const body = t.slice(CORRECTED.length), end = body.indexOf("\n\n"), said = (end >= 0 ? body.slice(0, end) : body).split("\n").map((l) => l.replace(/^(?:- | {2})/, "")).join("\n"), rest = end >= 0 ? usersWords(body.slice(end + 2)) : ""; return rest ? `${rest}\n\n${said}` : said; }
  if (RELAY_OWN.test(t)) return "";
  return t;
}
const CORRECTED = "The user corrected the task. Where this differs from what was asked before, this holds now:\n";
const RELAY_OWN = /^(?:Continue the task(?:\.(?:\s|$)| where we left off\. Check the current state of the repo first\.)|You ended your last turn with a question and changed nothing \()/;

/**
 * Deterministic skeleton from a session.
 * @param {import("./sessions.js").Session} session
 * @param {{recentTurns?: number, workspace?: string}} [opts]
 */
export function buildSkeleton(session, { recentTurns = 6, workspace } = {}) {
  session = { ...session, turns: session.turns.map((t) => (t.role === "user" ? { ...t, text: usersWords(t.text) } : t)) };
  const items = { decisions: [], facts: [], done: [], open: [], files: [] };
  let next = null, wall = null;
  const seen = new Set();
  const add = (section, text, meta) => {
    const key = `${section}:${text.toLowerCase().replace(/\s+/g, " ")}`;
    if (seen.has(key)) return;
    seen.add(key);
    items[section].push({ text: clip(text, meta.user ? MAX_USER_ITEM : MAX_ITEM), anchors: anchors(text), ...meta });
  };
  const supersede = (sentence, idx) => {
    const a = anchors(sentence);
    if (!a.size) return;
    for (const sec of ["decisions", "facts", "open", "next"]) {
      if (sec === "next") { if (next && next.turn < idx && overlap(a, anchors(next.text))) next = null; continue; }
      for (const it of items[sec]) if (!it.pinned && !it.superseded && it.turn < idx && overlap(a, it.anchors)) it.superseded = true;
    }
  };

  // The goal is the first real ask: an opening "tldr", "hi" or "continue" says nothing about the
  // task (found for real: a 779-turn session's goal came out as "tldr").
  const firstUser = session.turns.find((t) => t.role === "user" && isAsk(t.text) && !isOwnPrompt(t.text)) ?? session.turns.find((t) => t.role === "user");
  let goalText = splitSentences(firstUser?.text ?? "")[0] ?? null;
  // A compacted session's earlier work survives only in its summary (D-154). Its sections say what
  // was asked, what is pending and what comes next; the rest is the summarizer's notes on code and
  // errors, dense with names, so only its outright decisions count (as decisions it was noise:
  // seen for real on a compacted session).
  let summaryGoal = null;
  const pendingOf = (secs) => section(secs, "pending task", "pending");
  // A session compacted twice has two pending lists, and the later one replaces the earlier (found for
  // real, D-223: a script rebuilt after the first summary was handed over as still to do).
  const lastPending = session.turns.findLastIndex((t) => isCompactSummary(t) && pendingOf(summarySections(t.text)));
  session.turns.forEach((turn, idx) => {
    if (!isCompactSummary(turn)) return;
    const secs = summarySections(turn.text);
    const ask = section(secs, "primary request", "user's request", "request");
    if (ask && !session.turns.slice(0, idx).some((t) => t.role === "user")) summaryGoal ??= clip(summaryAsk(ask), MAX_USER_ITEM);
    if (idx === lastPending) for (const l of sectionLines(pendingOf(secs))) if (!/^none\b/i.test(l)) add("open", l, { turn: idx, summary: true });
    const nxt = sectionLines(section(secs, "optional next step", "next step")).join(" ");
    if (nxt && !/^none\b/i.test(nxt)) next = { text: clip(nxt), turn: idx };
    for (const sec of [section(secs, "key decision", "decision"), section(secs, "problem solving")]) {
      // A quoted line is someone's words the summary quotes (a list of user messages), not a decision.
      for (const l of sectionLines(sec)) if (!/^["“'`]/.test(l)) for (const x of splitSentences(l)) if (RE.strongDecision.test(x)) add("decisions", x, { turn: idx });
    }
    for (const m of String(turn.text).matchAll(RE.file)) add("files", m[1].replace(/^\.\//, ""), { turn: idx });
  });
  if (summaryGoal) goalText = null;
  session.turns.forEach((turn, idx) => {
    if (isCompactSummary(turn) || turn.text === PICTURE_ONLY) return;
    const user = turn.role === "user";
    for (const s of splitSentences(turn.text)) {
      // A link or URL that mentions limits ("[Usage limit best practices](https://…)") is a
      // reference, not the agent hitting one (found for real in a Codex session, D-157).
      if (!user && RE.limit.test(s.replace(/\[[^\]]*\]\([^)]*\)/g, "").replace(/https?:\/\/\S+/g, "")) && s.length < 200) { wall = { text: clip(s), turn: idx }; continue; }
      if (RE.supersede.test(s)) supersede(s, idx);
      for (const m of s.matchAll(RE.file)) add("files", m[1].replace(/^\.\//, ""), { turn: idx });
      const isQuestion = /\?$/.test(s);
      const solid = isConcrete(s);
      // Users state requirements; assistants mostly explain. From assistant turns only concrete
      // sentences (numbers, names, identifiers, paths) count, so generic advice stays out.
      // Offers, lead-ins and fragments under three words from the assistant are not decisions or facts.
      // Narration and offers are never decisions, facts or "done"; a short status ("Server is up.")
      // isn't a decision or fact either, but a short "done" ("Merged #12.") is.
      const talk = !user && (RE.chatter.test(s) || RE.narration.test(s));
      const chatter = talk || (!user && s.split(/\s+/).length < 5);
      if (!chatter && (user || (!isQuestion && solid)) && !(goalText && s === goalText) && !notAFact(s, user)) {
        // A user's decision or correction always counts; an assistant's only when concrete.
        if (user && isStep(s)) { /* a step order, not a fact */ }
        else if ((RE.decision.test(s) || RE.supersede.test(s)) && (user || solid || RE.strongDecision.test(s))) add("decisions", s, { turn: idx, user });
        // A user's sentence is a fact when it states a constraint, or is short and concrete and not
        // a request: a long request with numbers in it is the request, already in Goal or Latest (D-165).
        else if ((user && RE.constraint.test(s)) || (solid && s.length < 260 && !(turn.role === "assistant" && RE.done.test(s)) && !(user && s.split(/\s+/).length > 25))) add("facts", s, { turn: idx, user });
      }
      if (!user && !talk && solid && RE.done.test(s) && !isQuestion && !RE.open.test(s)) add(RE.unfinished.test(s) ? "open" : "done", s, { turn: idx });
      if (RE.open.test(s) || (turn.role === "user" && isQuestion && idx < session.turns.length - 1 && !answered(session, idx))) add("open", s, { turn: idx });
      if (RE.next.test(s)) next = { text: clip(s), turn: idx };
    }
  });

  // Explicit notes win: verbatim, pinned, never superseded by extraction.
  const goalNote = [...session.notes].reverse().find((n) => n.kind === "goal");
  for (const n of session.notes) {
    const sec = { decision: "decisions", fact: "facts", done: "done", open: "open", file: "files" }[n.kind];
    if (sec) add(sec, n.text, { turn: Infinity, pinned: true, note: true });
    if (n.kind === "next") next = { text: n.text, turn: Infinity };
  }

  const userTurns = session.turns.filter((t) => t.role === "user" && t.text !== PICTURE_ONLY);
  // The user's most recent real instruction. The goal comes from the first message ("do steps 1 and
  // 2, then stop"), so without this the next agent can stop early (seen for real). Bare step orders
  // ("Continue.") say nothing new and are skipped.
  // In a compacted session the goal came from the summary, so the first message after it is a request like any other.
  // A one-word "hello" or "?" asks nothing either (found for real); "merge it" does.
  const lastAsk = [...userTurns].reverse().find((t) => !isOwnPrompt(t.text) && !isStep(String(t.text ?? "").trim()) && String(t.text ?? "").trim().split(/\s+/).filter((w) => /\w/.test(w)).length >= 2 && (summaryGoal || t !== firstUser));
  const lastAskIdx = lastAsk ? session.turns.indexOf(lastAsk) : -1;
  // The agent's open items from before the user's latest real instruction were answered by it
  // (seen for real: "still blocked on you" after the user had granted what was needed).
  // A compacted session's pending tasks are the user's work list, not the agent waiting on them, so they stay.
  for (const it of items.open) if (!it.user && !it.pinned && !it.summary && it.turn < lastAskIdx) it.superseded = true;
  // "Done" lines that say the same thing again: keep the latest (seen for real: one status six times).
  dedupeSimilar(items.done);

  const sections = {};
  for (const sec of SECTION_ORDER) {
    const live = items[sec].filter((i) => !i.superseded);
    // Keep pinned items, then the most recent ones up to the cap.
    const pinned = live.filter((i) => i.pinned);
    const rest = live.filter((i) => !i.pinned).slice(-(Math.max(0, CAPS[sec] - pinned.length)));
    sections[sec] = [...rest, ...pinned].map((i) => i.text);
  }
  // The goal is what the user first asked. In a compacted session that ask is only in the summary,
  // and the first message after it is a mid-session request (seen for real), so the summary wins.
  sections.goal = goalNote?.text ?? session.meta?.goal ?? summaryGoal ?? clip(splitSentences(firstUser?.text ?? "").slice(0, 2).join(" "), MAX_USER_ITEM) ?? null;
  // A "next step" the agent moved past (two or more of its turns came after it) is stale. What it
  // was doing last is then the better pointer (seen for real).
  // Agent turns with real content: a turn that is only a limit message (it can repeat, seen for real) isn't one.
  const agentTurns = session.turns.map((t, i) => (t.role === "assistant" && !splitSentences(t.text).every((x) => RE.limit.test(x)) ? i : -1)).filter((i) => i >= 0);
  const after = next && next.turn !== Infinity ? agentTurns.filter((i) => i > next.turn).length : 0;
  sections.next = next && after < 2 ? next.text : null;
  const lastAgent = agentTurns.at(-1);
  if (!sections.next && lastAgent != null) {
    // The last few sentences across the agent's last two turns: what it was fixing, and how far it got.
    const said = agentTurns.slice(-2).flatMap((i) => splitSentences(session.turns[i].text)).filter((x) => !RE.limit.test(x));
    if (said.length) sections.inProgress = clip(said.slice(-3).join(" "));
  }
  // A session whose last word was the agent's finished answer didn't stop mid-work (D-215, found for
  // real: a session that ended on a full reply was handed over as "in progress, finish this first").
  // The importers record how it ended; with no record, it's taken as cut off, as before.
  if (sections.inProgress && session.meta?.ended === "answer" && !wall) { sections.lastSaid = sections.inProgress; delete sections.inProgress; }
  // A turn cli-baton ran itself (it records the target that answered) ended on that answer: in a relay
  // it was handed on as "in progress, finish this first" and as "still to do" (found in a rehearsal,
  // D-247). A turn cut off after it records nothing, so this says only what that turn ended with. An
  // answer that says part of it is still to do stays in progress.
  else if (sections.inProgress && session.turns[lastAgent]?.actor?.target && !RE.unfinished.test(sections.inProgress) && !wall) { sections.lastTurnSaid = sections.inProgress; delete sections.inProgress; }
  // An unfinished step the agent was on when it stopped is said once, under "In progress", not
  // again under Open items.
  if (sections.inProgress) sections.open = sections.open.filter((t) => !sections.inProgress.includes(t));
  if (wall && wall.turn >= (agentTurns.at(-1) ?? -1) - 1) sections.stopped = wall.text;
  sections.latest = lastAsk ? clip(String(lastAsk.text).trim(), MAX_USER_ITEM) : null;
  if (lastAsk?.whileWorking) sections.latestAdds = true; // it adds to the request under way (D-303)
  const older = session.turns.slice(0, Math.max(0, session.turns.length - recentTurns));
  // Condensed older turns: only sentences that carry specifics survive. A test-run report is left out
  // when a later turn reports one too (D-216): the latest result is the one that matters.
  let prevGist = null;
  const lastTestTurn = session.turns.findLastIndex((t) => t.role === "assistant" && splitSentences(t.text).some((x) => TEST_STATUS.test(x)));
  sections.earlier = older.map((t, ti) => {
    const ss = splitSentences(t.text).filter((x) => ti === lastTestTurn || !TEST_STATUS.test(x) || t.role !== "assistant");
    const keep = ss.filter(isConcrete).slice(0, 3);
    const gist = keep.length ? keep.join(" ") : t.role === "user" ? ss[0] ?? "" : "";
    if (!gist) return null;
    // A run of near-identical turns (an agent repeating "still waiting") is said once.
    if (t.role === "assistant" && prevGist && similar(gist, prevGist)) return null;
    prevGist = t.role === "assistant" ? gist : null;
    return `${t.role === "assistant" ? "Assistant" : "User"}: ${clip(gist)}`;
  }).filter(Boolean);
  // Found for real (D-222): a 1,559-turn session's "condensed" earlier turns came to 141 KB, about
  // 40,000 tokens, handed to the next agent as its start. A bounded selection instead.
  sections.earlier = capEarlier(sections.earlier);
  if (workspace) sections.workspace = workspace;
  return sections;
}

/** Characters the earlier-turns section may take in a full handoff. */
export const EARLIER_MAX_CHARS = 12000;

/**
 * Earlier turns within `max` characters: the first (the original request), then the user's own
 * requests (latest first, up to half the room), then the most recent of the rest, kept in order, with
 * one line saying how many were left out. Under the limit, unchanged.
 */
export function capEarlier(list, max = EARLIER_MAX_CHARS) {
  if (!list?.length) return list;
  const size = (x) => x.length + 3;
  if (list.reduce((n, x) => n + size(x), 0) <= max) return list;
  // When cutting, a one- or two-word message ("continue", "tldr", "done?") says nothing to carry on with.
  const bare = (x) => /^User:\s*\S+(?:\s+\S+)?\s*$/.test(x);
  const keep = new Set([0]);
  let used = size(list[0]);
  list = list.map((x, i) => (i > 0 && bare(x) ? "" : x));
  const take = (i, limit) => { if (keep.has(i) || used + size(list[i]) > limit) return false; keep.add(i); used += size(list[i]); return true; };
  for (let i = list.length - 1; i > 0; i--) if (list[i].startsWith("User:")) take(i, max / 2);
  for (let i = list.length - 1; i > 0; i--) if (list[i]) take(i, max);
  const out = list.filter((x, i) => x && keep.has(i));
  const left = list.length - out.length;
  return [`(${left} of ${list.length} earlier turns left out to keep this short: the first request, your later requests and the most recent work are kept. \`cli-baton hist latest\` shows every turn.)`, ...out];
}

const words = (s) => new Set(String(s).toLowerCase().match(/[a-z0-9_.-]{3,}/g) ?? []);
/** Two lines that say nearly the same thing (word-set Jaccard >= 0.6). */
export function similar(a, b) {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return false;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  // Near-equal, or the shorter line says nothing the longer one doesn't.
  return n / (x.size + y.size - n) >= 0.6 || n / Math.min(x.size, y.size) >= 0.85;
}
// A test-run report ("The full suite passes: 215 passed, 1 skipped."): two of them are the same news
// with other counts, so only the latest is kept (D-216, found for real: a 380-turn session's handoff
// repeated it 18 times).
export const TEST_STATUS = /\b\d+ (?:passed|passing|tests? pass(?:ed)?)\b|\b(?:full |whole |test )?(?:test )?suite\b[^.]{0,40}\b(?:pass(?:es|ed)?|green)\b|\ball (?:\d+ )?tests? pass/i;
const sameTestNews = (a, b) => TEST_STATUS.test(a) && TEST_STATUS.test(b);
function dedupeSimilar(list) {
  for (let i = 0; i < list.length; i++) {
    if (list[i].pinned || list[i].superseded) continue;
    if (list.slice(i + 1).some((later) => !later.superseded && (similar(list[i].text, later.text) || sameTestNews(list[i].text, later.text)))) list[i].superseded = true;
  }
}

// A bare step order ("Continue.", "Now do step 3.") says nothing new. A longer message that starts
// the same way usually adds instructions ("continue, don't stop, and record a demo video"): it counts.
// A whole message that only says go ahead ("Try again", "yes", "ok", "go on") is a step too (seen
// for real: "Try again" shown as the user's latest request). "yes, use Postgres 17" is not.
const BARE = /^(?:yes|yep|yeah|ok(?:ay)?|sure|go|go on|carry on|resume|retry|try again|again|continue|proceed)[.!]*$/i;
const isStep = (t) => BARE.test(t.trim()) || (RE.step.test(t) && t.split(/\s+/).length <= 6);
/**
 * What cli-baton itself sent an agent. It is in the session as a user message, and became the title of a
 * picked-up relay ("### System …", found for real, D-235) and the goal in a handoff (D-256).
 */
const OWN_PROMPT = /^(?:#{1,3} (?:System|Brief from cli-baton|Project memory|Handoff)\b|Continue the task\.(?:\s|$))/;
export const isOwnPrompt = (text) => OWN_PROMPT.test(String(text ?? "").trimStart());
/** What `cli-baton continue` opens an agent with: a person is in that session, though they typed nothing yet. */
export const opensHandoff = (text) => /^Read \.clibaton\/handoff\.md first/.test(String(text ?? ""));

/** A message that asks for something: at least three words, and not a bare step order. */
export const isAsk = (text) => { const t = String(text ?? "").trim(); return t !== PICTURE_ONLY && t.split(/\s+/).filter((w) => /\w/.test(w)).length >= 3 && !isStep(t); };

const STARTERS = new Set("the this that these those we it its let's lets use our a an in on at before after each please actually correction update scratch got noted understood make if when then so and but also yes no ok okay sure thanks thank i you they there here what which who how why where all any some every most more many keep monitoring communication documentation edge automating rollback".split(" "));

// Concrete = carries a specific value: a number, an identifier or path, a quoted token, or a
// proper name (a capitalized word mid-sentence, or a leading name that is not a common opener).
export function isConcrete(s) {
  if (RE.number.test(s) || RE.ident.test(s) || /[`"'][^`"']{2,}[`"']/.test(s) || /\S+\/\S+|\S+\.(?:[a-z]{1,5})\b/.test(s)) return true;
  const words = s.split(/\s+/);
  if (/^[A-Z][a-z]{2,}$/.test(words[0]?.replace(/[,:;.]$/, "")) && !STARTERS.has(words[0].replace(/[,:;.]$/, "").toLowerCase())) return true;
  for (let i = 1; i < words.length; i++) {
    const w = words[i].replace(/^[("'`]+|[)"'`,:;.!?]+$/g, "");
    if (/^[A-Z][A-Za-z0-9-]+$/.test(w) && w !== "I" && !/[.:!?]$/.test(words[i - 1])) return true;
  }
  return false;
}

// Does the newer sentence `a` talk about the same thing as the older `b`? Either they share two
// anchors, or `a` covers every subject word of `b` ("The offsite moves to Lisbon" covers "The
// offsite is in Porto"). One shared word that leaves the rest of `b`'s subject out ("savings" in
// "first savings by May" vs "the savings target per month") is a different topic.
export function overlap(a, b) {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  if (n >= 2) return true;
  const topic = b.topic ?? new Set();
  if (n === 1 && topic.size) { for (const x of topic) if (!a.has(x)) return false; return true; }
  return n === 1 && b.size === 1;
}
function answered(session, idx) { return session.turns.slice(idx + 1).some((t) => t.role === "assistant"); }

/** Union of a skeleton and model-written sections. The model can add, never remove. */
export function mergeHandoff(skeleton, enriched) {
  if (!enriched || typeof enriched !== "object") return skeleton;
  const out = { ...skeleton };
  for (const sec of SECTION_ORDER) {
    const have = new Set((skeleton[sec] ?? []).map((s) => s.toLowerCase()));
    const extra = (Array.isArray(enriched[sec]) ? enriched[sec] : []).filter((s) => typeof s === "string" && s.trim() && !have.has(s.toLowerCase())).map((s) => clip(s));
    out[sec] = [...(skeleton[sec] ?? []), ...extra].slice(0, CAPS[sec] * 2);
  }
  if (!out.goal && typeof enriched.goal === "string") out.goal = clip(enriched.goal);
  if (typeof enriched.next === "string" && enriched.next.trim()) out.next = clip(enriched.next);
  if (typeof enriched.summary === "string" && enriched.summary.trim()) out.summary = enriched.summary.trim().slice(0, 4000);
  return out;
}

export function renderHandoff(sections, { from, turns, earlier = true, history } = {}) {
  const lines = [`## Session handoff`];
  lines.push(`You are continuing an existing session${from ? ` that was running on ${from}` : ""}${turns ? ` (${turns} turns so far)` : ""}. Treat this as your own working memory. When items conflict, the later one wins.`);
  if (sections.goal) lines.push(`Goal: ${sections.goal}`);
  if (sections.latest) lines.push(`Latest request from the user${sections.latestAdds ? " (typed while the agent was still at work on the one before it, so both count)" : ""}: ${sections.latest}`);
  // Where the work stands comes before the lists: an agent reads the top first (seen for real: with
  // this at the bottom, the next agent took up the latest request and left a half-done fix unfinished).
  if (sections.inProgress) lines.push(`In progress when the session stopped (finish this first): ${sections.inProgress}`);
  if (sections.lastSaid) lines.push(`The session ended on a finished answer, not mid-work. Its last words: ${sections.lastSaid}`);
  if (sections.lastTurnSaid) lines.push(`The last finished turn ended with: ${sections.lastTurnSaid}`);
  if (sections.stopped) lines.push(`The previous agent stopped here because it hit its usage limit ("${sections.stopped}"). Pick up the work in progress; don't start over.`);
  const titles = { decisions: "Decisions", facts: "Facts and constraints", done: "Done", open: "Open items", files: "Key files" };
  for (const sec of SECTION_ORDER) {
    const list = sections[sec] ?? [];
    if (!list.length) continue;
    lines.push(`### ${titles[sec]}`);
    lines.push(sec === "files" ? list.join(", ") : list.map((s) => `- ${s}`).join("\n"));
  }
  if (sections.next) lines.push(`Next step: ${sections.next}`);
  if (sections.workspace) lines.push(`### Workspace\n${sections.workspace}`);
  if (sections.codeMap) lines.push(sections.codeMap);
  if (sections.summary) lines.push(`### Summary\n${sections.summary}`);
  if (earlier && sections.earlier?.length) lines.push(renderEarlier(sections));
  // Every exact turn stays reachable (D-175): the last line says how, in about 30 tokens.
  if (history) lines.push(typeof history === "string" ? history : history.full);
  return lines.join("\n");
}

// Progressively smaller renderings for tight budgets, largest first. Each step loses the least
// valuable part first: done/open lists, then lead-in words, then the oldest facts.
export function handoffVariants(sections, { from, history } = {}) {
  const clean = (s) => s.replace(/^(?:actually,?\s*)?(?:change of plan:|correction:|update:|scratch that,?|note:)\s*/i, "").replace(/^./, (c) => c.toUpperCase());
  const known = [];
  const seen = new Set();
  for (const s of [...(sections.facts ?? []), ...(sections.decisions ?? [])]) {
    const c = clip(clean(s)).slice(0, 180);
    const k = c.toLowerCase();
    if (!seen.has(k)) { seen.add(k); known.push(c); }
  }
  // Facts and decisions interleave in time; re-sort is not possible without turn indexes, so the
  // facts block keeps its order and decisions (which include later changes) come after it.
  const render = (items, withExtras, withLatest = true) => {
    // One header line: on a tight budget every line costs a fact (D-175).
    const lines = [`## Session handoff (compact${from ? `, from ${from}` : ""}; later items override earlier ones)`];
    if (sections.goal) lines.push(`Goal: ${clip(sections.goal).slice(0, 200)}`);
    if (withLatest && sections.latest) lines.push(`Latest request: ${(splitSentences(sections.latest)[0] ?? sections.latest).slice(0, 160)}`);
    if (items.length) lines.push(`Known:\n${items.map((s) => `- ${s}`).join("\n")}`);
    if (sections.files?.length) lines.push(`Files: ${sections.files.join(", ")}`);
    if (sections.next) lines.push(`Next: ${sections.next}`);
    if (withExtras && sections.open?.length) lines.push(`Open:\n${sections.open.map((s) => `- ${s}`).join("\n")}`);
    if (history) lines.push(typeof history === "string" ? history : history.compact);
    return lines.join("\n");
  };
  const out = [render(known, true), render(known, false)];
  // The tightest variants give the latest request's line back to facts (the request is usually
  // still among the recent turns); losing several facts for one line is the worse trade.
  // Finer steps lose fewer facts when a rendering misses the budget by a few tokens (D-175: the
  // history line made the 15% steps drop a whole step on tight budgets).
  for (const keep of [0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.62, 0.55, 0.4]) out.push(render(known.slice(Math.floor(known.length * (1 - keep))), false, false));
  return out;
}

export function renderEarlier(sections) {
  return sections.earlier?.length ? `### Earlier turns (condensed)\n${sections.earlier.map((s) => `- ${s}`).join("\n")}` : "";
}

// JSON schema for model enrichment (structured call to a summarizer target).
export const HANDOFF_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["goal", "decisions", "facts", "done", "open", "next", "files", "summary"],
  properties: {
    goal: { type: "string" },
    decisions: { type: "array", items: { type: "string" } },
    facts: { type: "array", items: { type: "string" } },
    done: { type: "array", items: { type: "string" } },
    open: { type: "array", items: { type: "string" } },
    next: { type: "string" },
    files: { type: "array", items: { type: "string" } },
    summary: { type: "string" }
  }
};

export function enrichmentPrompt(transcriptText) {
  return [
    "Write a handoff for another AI assistant that will continue this session without seeing it.",
    "Keep every concrete fact: names, numbers, versions, file paths, decisions and their reasons, constraints, what is done and what is open.",
    "If something was changed later in the session, keep only the latest version.",
    "Summary: 3–8 sentences on how the work got where it is.",
    "",
    "Session transcript:",
    transcriptText
  ].join("\n");
}
