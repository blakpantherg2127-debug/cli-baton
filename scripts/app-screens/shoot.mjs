// Screenshots of the Windows app's screen in every state, for each look (D-330). Run in CI with the
// browser that is already on the machine (Edge on Windows, the same engine as the app's window, or
// Chrome on Linux): nothing is downloaded but this folder's pinned playwright-core.
//
// The data is EXAMPLE data, built here in the shape of the dashboard's report: these pictures show the
// states, not anyone's work. The app itself only ever shows the report cli-baton gives it.
//
// node scripts/app-screens/shoot.mjs <out folder> [--channel msedge|chrome] [--looks night] [--only narrow]
// --only takes the pictures whose name has that text, for a quick look: CI takes them all, with the keyboard checks.
//
// It also checks the layout of each Home screen and fails if any check fails: the lens stays inside the
// window and off the hour labels, no card or words cover the moon or the sun, no card sits under the
// glass bar, the bar leaves the timeline free, no label on the timeline is cut off, the house is off it.
// On the first start, whose sheet covers the scene, it checks the sheet instead: its buttons show whole
// and its title, focused for screen readers, draws no focus box.
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const core = join(here, "..", "..", "packages", "core");
const { appFileMap } = await import(pathToFileURL(join(core, "src", "dashboard.js")).href);
const st = await import(pathToFileURL(join(core, "src", "settings.js")).href);

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), "app-screens");
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const channel = opt("--channel", process.platform === "win32" ? "msedge" : "chrome");
const looks = opt("--looks", "night").split(",");
const only = opt("--only", null);
mkdirSync(out, { recursive: true });

const M = 60000, H = 60 * M;
const day = (h, m = 0, d = 29) => Date.UTC(2026, 11, d, h, m);
const claude = (over = {}) => ({ target: "sonnet", adapter: "claude", provider: "anthropic-subscription", state: "ready", window: { name: "five_hour", usedPercent: 38, resetsAt: null }, ...over });
const codex = (over = {}) => ({ target: "codex", adapter: "codex", provider: "openai-subscription", state: "ready", window: { name: "five_hour", usedPercent: 41, resetsAt: null }, ...over });
const agy = (over = {}) => ({ target: "agy", adapter: "agy", provider: "google", state: "unavailable", code: "AUTH_REQUIRED", window: null, ...over });
const relay = (over = {}) => ({ project: "reports-app", path: "C:\\work\\reports-app", id: "r1", ref: "r1", goal: "Add CSV export to the reports page", branch: "baton/relay-r1", status: "running", phase: "running", agent: "codex", turns: 2, tests: "0 failed, 9 passed", startedAt: null, endedAt: null, verification: null, spans: [], merge: { into: "main" }, ...over });
const report = (now, over = {}) => ({ at: now, firstVisit: false, paused: null, relays: [], queued: [], finished: [], stopped: [], handOvers: [], agents: [claude(), codex(), agy()], counts: {}, ...over });

/** Each state, at a time of day, with the report it shows. */
function scenarios() {
  const night = day(3, 6);
  const csv = relay({ id: "r0", ref: "r0", goal: "Add CSV export to the reports page", phase: "finished", status: "done", agent: null, endedAt: day(1, 12), tests: "0 failed, 22 passed", verification: { ok: true, full: true, checks: [{ command: "npm test", ok: true }] }, merged: false, spans: [{ agent: "sonnet", from: day(23, 14, 28), to: day(1, 12) }],
    repo: "C:\\work\\reports-app", prReady: false, prWhy: "This project has no GitHub remote, so there is no pull request to open.", changed: { files: [{ file: "src/reports/export.js", added: 64, removed: 3 }, { file: "src/reports/page.js", added: 9, removed: 1 }, { file: "test/export.test.js", added: 41, removed: 0 }], added: 114, removed: 4, more: 0 },
    asked: [{ text: "Add a CSV export button to the reports page.", met: true, how: "shown in src/reports/page.js line 42" }, { text: "Each row is one order.", met: true, how: "checked by running node -e \"…\", which passes" }, { text: "Keep npm test passing.", met: true, how: "npm test passes" }] });
  const checkout = relay({ id: "r2", ref: "r2", project: "shop", path: "C:\\work\\shop", goal: "Show the delivery date at checkout", spans: [{ agent: "sonnet", from: day(1, 20), to: day(2, 41) }, { agent: "codex", from: day(2, 41), to: night, live: true }], startedAt: day(1, 20),
    // What the agent is on (D-364): its file, its last test run, how long this turn has gone.
    live: { since: day(2, 41), at: night - 40000, target: "codex", doing: "changing", file: "src/checkout/delivery-date.js", command: null, tests: { passed: 31, failed: 2, at: night - 5 * 60000 } } });
  return {
    "running-night": { now: night, report: report(night, { relays: [checkout], finished: [csv], stopped: [{ tool: "claude", sessionId: "s1", cwd: "C:\\work\\shop", at: day(2, 41), ask: "Show the delivery date at checkout", busy: true }], agents: [claude({ state: "cooling", until: day(4, 20) }), codex({ window: { name: "five_hour", usedPercent: 38, resetsAt: day(6, 10) } }), agy()] }) },
    "needs-you-morning": { now: day(7, 40), report: report(day(7, 40), { finished: [csv], stopped: [{ tool: "claude", sessionId: "s2", cwd: "C:\\work\\booking-api", at: day(6, 55), ask: "Fix the login redirect after a password reset", window: "five_hour", until: day(11, 0), busy: false, file: "x" }], agents: [claude({ state: "cooling", until: day(11, 0) }), codex(), agy()] }) },
    "finished-morning": { now: day(8, 15), report: report(day(8, 15), { finished: [relay({ id: "r2", ref: "r2", project: "shop", goal: "Show the delivery date at checkout", phase: "finished", status: "done", agent: null, endedAt: day(5, 58), tests: "0 failed, 31 passed", verification: { ok: true, full: true, checks: [{ command: "npm test", ok: true }] }, merged: false, spans: [{ agent: "sonnet", from: day(1, 20), to: day(2, 41) }, { agent: "codex", from: day(2, 41), to: day(5, 58) }] }), csv] }) },
    "waiting-reset": { now: day(4, 10), report: report(day(4, 10), { relays: [relay({ phase: "waiting", status: "waiting", agent: null, waitingUntil: day(4, 50), spans: [{ agent: "sonnet", from: day(0, 30), to: day(2, 5) }, { agent: "codex", from: day(2, 5), to: day(3, 52) }, { wait: true, from: day(3, 52), to: day(4, 50) }] })], agents: [claude({ state: "cooling", until: day(4, 50) }), codex({ state: "cooling", until: day(5, 30) }), agy()] }) },
    // At a limit with nobody able to take over: Claude Code waits for its reset, Codex isn't signed in.
    // A session stopped in a folder that isn't a git project yet: why, what Set it up commits and leaves out, and the commands.
    "limit-no-git-afternoon": { now: day(15, 30), report: report(day(15, 30), { stopped: [{ tool: "claude", sessionId: "s6", cwd: "C:\\Users\\Sam\\shop-site", at: day(14, 2), ask: "Add our opening hours to the page", window: "five_hour", until: day(18, 0), busy: false, file: "x", why: "C:\\Users\\Sam\\shop-site isn't a git project", hint: "git init", noGit: true, gitSetup: { refuse: null, git: true, files: 3, bytes: 48213, leftOut: [{ path: ".env", why: "it looks like a secret (keys or passwords)" }, { path: "node_modules/", why: "it is downloaded, not written" }], leftOutMore: 0, gitignore: true } }] }) },
    "limit-nobody-afternoon": { now: day(15, 30), report: report(day(15, 30), { stopped: [{ tool: "claude", sessionId: "s5", cwd: "C:\\work\\reports-app", at: day(14, 2), ask: "Add a chart to the weekly report", window: "five_hour", until: day(18, 0), busy: false, file: "x" }], agents: [claude({ state: "cooling", until: day(18, 0), window: { name: "five_hour", usedPercent: 100, resetsAt: day(18, 0) } }), codex({ state: "unavailable", code: "AUTH_REQUIRED", window: null })] }) },
    "paused-evening": { now: day(21, 0), report: report(day(21, 0), { paused: day(20, 34), relays: [relay({ phase: "interrupted", status: "running", agent: null, spans: [{ agent: "codex", from: day(19, 50), to: day(20, 34) }] })] }) },
    "failed-midmorning": { now: day(10, 5), report: report(day(10, 5), { finished: [relay({ id: "r7", ref: "r7", project: "notes-sync", goal: "Sync notes when the laptop wakes", phase: "finished", status: "stuck", agent: null, endedAt: day(9, 20), summary: "No progress in 4 turns: the same 3 tests fail.", verification: { ok: false, full: true, problems: ["3 tests fail"] }, spans: [{ agent: "codex", from: day(7, 30), to: day(8, 40) }, { agent: "sonnet", from: day(8, 40), to: day(9, 20) }] })] }) },
    // Only a dismissed task: Finished says where it is, and the timeline still shows what ran.
    "dismissed-noon": { now: day(12, 40), report: report(day(12, 40), { finished: [relay({ id: "r9", ref: "r9", goal: "Rename the settings page", phase: "finished", status: "done", agent: null, endedAt: day(12, 18), dismissed: true, tests: "0 failed, 7 passed", verification: { ok: true, full: true }, merged: true, spans: [{ agent: "sonnet", from: day(11, 58), to: day(12, 18) }] })] }) },
    "first-noon": { now: day(12, 0), report: report(day(12, 0), { firstVisit: true }) },
    "idle-noon-short-job": { now: day(12, 30), report: report(day(12, 30), { finished: [relay({ id: "r9", ref: "r9", goal: "Rename the settings page", phase: "finished", status: "done", agent: null, endedAt: day(12, 18), tests: "0 failed, 7 passed", verification: { ok: true, full: true }, merged: true, spans: [{ agent: "sonnet", from: day(11, 58), to: day(12, 9) }, { agent: "codex", from: day(12, 9), to: day(12, 11) }] }), relay({ id: "r8", ref: "r8", goal: "Fix the sign-in page", phase: "finished", status: "done", agent: null, endedAt: day(8, 0), tests: "0 failed, 12 passed", verification: { ok: true, full: true }, merged: true, spans: [{ agent: "sonnet", from: day(6, 0), to: day(8, 0) }] })] }) },
    "two-days": { now: day(9, 0, 30), report: report(day(9, 0, 30), { relays: [relay({ goal: "Move the app to the new payments API", project: "billing", spans: [{ agent: "sonnet", from: day(10, 0), to: day(15, 0) }, { wait: true, from: day(15, 0), to: day(17, 30) }, { agent: "codex", from: day(17, 30), to: day(23, 50) }, { agent: "sonnet", from: day(23, 50), to: day(6, 0, 30) }, { agent: "codex", from: day(6, 0, 30), to: day(9, 0, 30), live: true }] })] }) },
    // Finished, with a question: it changed what existing tests expect.
    "tests-changed": { now: day(9, 20), report: report(day(9, 20), { finished: [relay({ id: "r8", ref: "r8", project: "shop", path: "C:\\work\\shop", goal: "Show zero without a sign", phase: "finished", status: "stuck", agent: null, endedAt: day(9, 2), tests: "0 failed, 48 passed", verification: { ok: false, full: true, problems: [] },
      question: { tests: 4, changed: 4, removed: 0, skipped: 0, deleted: 0, more: 0, command: null, changes: ["cart", "refund", "discount", "shipping"].map((n) => ({ kind: "changed", file: `src/${n}.test.js`, name: `${n} total`, old: "+$0.00", new: "$0.00", oldMark: [0, 1], newMark: null })) } })] }) },
    "offline": { now: day(19, 30), report: null },
    // Nothing new from the agent for a while (D-364): a quiet line, not an alarm.
    "running-quiet": { now: night, report: report(night, { relays: [{ ...checkout, live: { ...checkout.live, at: night - 9 * 60000, doing: "running", file: null, command: "npm run build && npm test" } }], agents: [claude(), codex(), agy()] }) },
    // Just finished, in a project without pull requests: the last agent's short bar ends where the lens rests.
    "finished-just-now": { now: day(4, 38), report: report(day(4, 38), { finished: [relay({ id: "r4", ref: "r4", phase: "finished", status: "done", agent: null, endedAt: day(4, 37), tests: "0 failed, 443 passed", verification: { ok: true, full: true, checks: [{ command: "npm test", ok: true }] }, merged: false, prReady: false, changed: { files: [{ file: "src/reports/export.js", added: 64, removed: 3 }, { file: "src/reports/page.js", added: 9, removed: 1 }, { file: "test/export.test.js", added: 41, removed: 0 }], added: 114, removed: 4, more: 0 }, spans: [{ agent: "sonnet", from: day(3, 52), to: day(4, 29) }, { agent: "codex", from: day(4, 29), to: day(4, 37) }] })] }) },
    // Keep it (D-362): kept, with Undo it; stopped halfway and being finished; and refused, with why.
    "kept-morning": { now: day(8, 15), report: report(day(8, 15), { finished: [{ ...csv, merged: true, kept: { into: "main", at: day(8, 10), how: "fast-forward" }, changed: null }] }) },
    "keep-halfway": { now: day(8, 15), report: report(day(8, 15), { finished: [{ ...csv, halfway: true }] }) },
    "keep-refused": { now: day(8, 15), report: report(day(8, 15), { finished: [csv] }), answer: { status: 409, body: { ok: false, reason: "Your own changes to src/reports/export.js aren't in git yet, and the work changes that file too. Nothing was changed, so yours are safe. Finish with that file in your editor, or use \"Do it by hand instead\", then try again." } } },
    "keep-stopped": { now: day(8, 15), report: report(day(8, 15), { finished: [{ ...csv, stopped: { what: "keep", left: ["src/reports/export.js"] } }] }) },
    "keep-done": { now: day(8, 15), report: report(day(8, 15), { finished: [csv] }), answer: { status: 200, body: { ok: true, text: "The work is in main, and the folder is back on main." } } },
    // The first start: Claude Code ready, Codex installed but not signed in, Git missing.
    "first-start": { now: day(10, 0), report: report(day(10, 0), { firstVisit: true }), setup: { agents: [{ adapter: "claude", found: true, signedIn: true }, { adapter: "codex", found: true, signedIn: false }, { adapter: "gemini-cli", found: false }, { adapter: "agy", found: false }], git: false, seen: false, takeover: false } }
  };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".txt": "text/plain" };
const settingsDir = mkdtempSync(join(tmpdir(), "screens-settings-"));
// Phone messages (D-366): the services as notify setup knows them, and what /phone answers in each state.
const SERVICES = (await import(pathToFileURL(join(core, "src", "notify-setup.js")).href)).SERVICES.filter((x) => x.kind !== "apprise").map(({ kind, name, note, need, page }) => ({ kind, name, note, need, page }));
const tg = SERVICES.find((x) => x.kind === "telegram");
const PHONE = {
  none: { services: SERVICES, set: [], setup: null },
  telegram: { services: SERVICES, set: [{ kind: "telegram", name: "Telegram", from: "the app", canRemove: true }], setup: null },
  asking: { services: SERVICES, set: [], setup: { kind: "telegram", lines: [tg.need, "In Telegram, talk to @BotFather, send /newbot and follow its steps. It gives you a token."], ask: { question: "Paste the bot's token:", secret: true, label: "The bot's token", done: null, optional: null }, confirm: null, done: false, working: false } },
  working: { services: SERVICES, set: [], setup: { kind: "telegram", lines: [tg.need, "In Telegram, talk to @BotFather, send /newbot and follow its steps. It gives you a token."], ask: null, confirm: null, done: false, working: true } },
  number: { services: SERVICES, set: [], setup: { kind: "telegram", lines: [tg.need, "In Telegram, talk to @BotFather, send /newbot and follow its steps. It gives you a token."], ask: { question: "Now send this number to @baton_bot in Telegram: 482913", secret: false, label: null, done: "I sent 482913", optional: null }, confirm: null, done: false, working: false } },
  failed: { services: SERVICES, set: [], setup: { kind: "ntfy", lines: [SERVICES.find((x) => x.kind === "ntfy").need], ask: null, confirm: "✗ The test message to ntfy failed: HTTP 502. Save it anyway?", done: false, working: false } }
};
// Who finishes tasks (D-399): what /agents-order.json answers. EXAMPLE rows, in the shape app-agents.js gives.
const agentRow = (ref, adapter, agent, model, does, extra = {}) => ({ ref, id: ref.startsWith("opencode:") ? null : ref, adapter, agent, model, name: model ? `${agent} (${model})` : agent, does, doesLine: { finishes: "Finishes tasks", checks: "Only checks finished work", unused: "Not used yet" }[does], limitLine: null, note: null, warning: null, asks: null, ...extra });
const AGENTS = {
  usual: { yours: true, stamp: "a1", opencode: true, order: [agentRow("claude-sonnet", "claude", "Claude Code", "sonnet", "finishes", { limit: { until: day(4, 20) } }), agentRow("codex", "codex", "Codex", null, "finishes"), agentRow("agy-fast", "agy", "Antigravity", "gemini-3-flash", "finishes", { note: "not signed in" })],
    more: [agentRow("opencode:deepseek/deepseek-v4-pro", "opencode", "OpenCode", "deepseek/deepseek-v4-pro", "unused", { note: "you used it on 12/28/2026", warning: "deepseek/deepseek-v4-pro runs on your own account in OpenCode: it can cost money, also while you're away." }),
      agentRow("pi", "pi", "Pi", null, "unused", { warning: "Pi never asks before it runs a command, also while you're away." }),
      agentRow("gemini-cli", "gemini-cli", "Gemini CLI", null, "unused", { note: "you left it out" })],
    checkOnly: [agentRow("gemini-flash", "gemini-api", "Gemini (API key)", "gemini-flash-latest", "checks", { name: "Gemini (API key) (gemini-flash-latest)" })] },
  nobody: { yours: false, stamp: "", opencode: true, order: [], more: [agentRow("opencode:opencode/big-pickle", "opencode", "OpenCode", "opencode/big-pickle", "unused", { note: "you used it on 12/28/2026" })], checkOnly: [] }
};
/** A save: the list in the order sent. A model never used here doesn't answer, so the list stays, with what came back. */
const saveAgents = (was, { order, skip = [] }) => {
  const all = [...was.order, ...was.more];
  if (order.some((ref) => !all.some((r) => r.ref === ref))) return { ...was, said: ["Left out: groq/openai/gpt-oss-120b doesn't work in your OpenCode: Groq API key is missing. `opencode auth login` sets up its provider."] };
  return { ...was, yours: true, said: [], order: order.map((ref) => ({ ...all.find((r) => r.ref === ref), does: "finishes", doesLine: "Finishes tasks", note: null })), more: all.filter((r) => !order.includes(r.ref)).map((r) => ({ ...r, does: "unused", doesLine: "Not used yet", ...(skip.includes(r.ref) ? { note: "you left it out" } : {}) })) };
};
let phoneAsked = 0;
const settingsBody = { settings: st.settingsData(st.resolveSettings({ env: { CLI_BATON_CONFIG_DIR: settingsDir } })), canChange: true, broken: null, phone: [] };
let current = null;
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/dashboard.json") { if (!current.report) { res.writeHead(503); return res.end("{}"); } res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(current.report)); }
  if (url.pathname === "/setup.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(current.setup ?? { agents: [], git: true, seen: true, takeover: false })); }
  // Phone messages (D-366): what /phone answers in each state.
  if (url.pathname === "/phone" || url.pathname.startsWith("/phone/")) { phoneAsked++; res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(current.phone ?? PHONE.none)); }
  // Not this way (D-365): sending fails here, so the page must keep what was typed.
  if (req.method === "POST" && url.pathname === "/correct") { res.writeHead(500, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: false, reason: "cli-baton isn't answering" })); }
  // One file's changes (D-363), as /diff answers: added, removed and unchanged lines, and what is left out.
  if (url.pathname === "/diff") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, file: url.searchParams.get("file"), status: "changed", kind: "text", shown: 9, left: 52, hidden: 0, hunks: [{ old: 12, new: 12, lines: [
    { t: " ", text: "export function exportRows(orders) {", at: 12 }, { t: "-", text: "  return orders.map((o) => [o.id, o.total]);", at: 13 }, { t: "+", text: "  // One row per order, with the date the customer sees.", at: 13 },
    { t: "+", text: "  return orders.map((o) => [o.id, o.placedAt.toISOString().slice(0, 10), o.total.toFixed(2)]);", at: 14 }, { t: " ", text: "}", at: 15 }, { t: " ", text: "", at: 16 },
    { t: "+", text: "export const header = [\"Order\", \"Date\", \"Total\"];", at: 17 }, { t: "+", text: "export const toCsv = (rows) => [header, ...rows].map((r) => r.join(\",\")).join(\"\\n\");", at: 18 }, { t: " ", text: "", at: 19 }] }] })); }
  // Whether a refusal still holds: here it does, so it stays beside the button.
  if (req.method === "POST" && url.pathname === "/keep/check") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(current.answer?.status === 409 ? { ok: false, reason: current.answer.body.reason } : { ok: true })); }
  if (req.method === "POST" && (url.pathname === "/keep" || url.pathname === "/undo")) { const a = current.answer ?? { status: 200, body: { ok: true, text: "Done." } }; res.writeHead(a.status, { "content-type": "application/json" }); return res.end(JSON.stringify(a.body)); }
  if (url.pathname === "/agents-order.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(current.agentsOrder ?? AGENTS.usual)); }
  if (url.pathname === "/agents-find.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ found: [agentRow("opencode:groq/openai/gpt-oss-120b", "opencode", "OpenCode", "groq/openai/gpt-oss-120b", "unused", { warning: "groq/openai/gpt-oss-120b runs on your own account in OpenCode: it can cost money, also while you're away.", asks: "Adding it asks it one short question first, on your account in OpenCode." })] })); }
  if (req.method === "POST" && url.pathname === "/agents-order") {
    let sent = "";
    req.on("data", (d) => { sent += d; });
    req.on("end", () => { const now = saveAgents(current.agentsOrder ?? AGENTS.usual, JSON.parse(sent)); current = { ...current, agentsOrder: { ...now, said: [] } }; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, ...now })); });
    return;
  }
  if (url.pathname === "/settings.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(settingsBody)); }
  const f = appFileMap().get(url.pathname);
  if (!f) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" });
  res.end(readFileSync(f));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ channel });
const shots = [], problems = [];
/** Layout checks on the page as drawn (D-330): one line for each problem found. */
const check = (onlySheet) => {
  const out = [], W = innerWidth;
  const box = (e) => (e && !e.hidden && e.offsetParent !== null ? e.getBoundingClientRect() : null);
  const hit = (a, b) => Boolean(a && b && a.width > 0 && b.width > 0 && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom);
  const lens = box(document.getElementById("lens"));
  if (lens && (lens.left < 0 || lens.right > W)) out.push(`the lens leaves the window (${Math.round(lens.left)} to ${Math.round(lens.right)} of ${W})`);
  const drawn = JSON.parse(document.getElementById("sky").dataset.drawn || "{}");
  const cards = [...document.querySelectorAll(".card")].map((c) => c.getBoundingClientRect());
  const words = [...document.querySelectorAll("#home > *")].filter((e) => !e.hidden && e.textContent.trim()).map((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); });
  for (const d of drawn.discs ?? []) {
    const b = { left: d.x - d.r, right: d.x + d.r, top: d.y - d.r, bottom: d.y + d.r, width: 2 * d.r };
    if (cards.some((c) => hit(b, c))) out.push(`a card covers the ${d.kind}`);
    if (words.some((w) => hit(b, w))) out.push(`the ${d.kind} is behind the words`);
  }
  if (hit(box(document.querySelector(".nav")), box(document.getElementById("line")))) out.push("the bottom bar covers the timeline");
  const h = drawn.house;
  if (h && hit({ left: h.x, right: h.x + h.w, top: h.y, bottom: h.y + h.h, width: h.w }, box(document.getElementById("track")))) out.push("the house is on the timeline");
  for (const s of document.querySelectorAll(".seg")) if (s.scrollWidth > s.clientWidth + 1) out.push(`cut off on the timeline: "${s.textContent}"`);
  // Under the glass bar is the scene, never a card, so the page names and the pause button stay readable.
  const nav = document.querySelector(".nav");
  for (const g of [document.getElementById("bar"), document.getElementById("hold")]) {
    const r = box(g);
    if (!r) continue;
    for (let i = 1; i < 8; i++) for (const y of [r.top + r.height * 0.3, r.top + r.height * 0.7]) {
      const x = r.left + (r.width * i) / 8;
      if (x < 0 || x >= W || y < 0 || y >= innerHeight) continue;
      const under = document.elementsFromPoint(x, y).find((e) => !nav.contains(e));
      if (under?.closest(".card")) { out.push(`a card is under the glass bar at ${Math.round(x)},${Math.round(y)}`); i = 8; break; }
    }
  }
  // The lens never sits on an hour's label.
  for (const t of document.querySelectorAll(".tlabel")) if (hit(lens, t.getBoundingClientRect())) out.push(`the lens covers the label "${t.textContent}"`);
  // Where the lens rests it never covers part of a bar's name.
  for (const s of document.querySelectorAll(".seg")) {
    if (!s.textContent) continue;
    const r = document.createRange(); r.selectNodeContents(s); const n = r.getBoundingClientRect();
    if (lens && n.left < lens.right && n.right > lens.left) out.push(`the lens covers part of "${s.textContent}" on the timeline`);
  }
  // An open sheet: its buttons at the foot show whole, and a focused heading (focused so a screen reader
  // starts there; it isn't something to press) draws no focus box.
  const sheetOut = [], sh = box(document.getElementById("sheet"));
  if (sh) for (const b of document.querySelectorAll("#sheet .first-acts button, #sheet .first-acts a")) {
    const r = b.getBoundingClientRect();
    if (r.top < sh.top - 0.5 || r.bottom > sh.bottom + 0.5 || r.left < sh.left - 0.5 || r.right > sh.right + 0.5) sheetOut.push(`the button "${b.textContent}" is cut off`);
  }
  const f = document.activeElement;
  if (f && f !== document.body && !f.matches("button, a, input, select, textarea, [role=slider], [role=switch], [role=radio], [role=checkbox]")) {
    const cs = getComputedStyle(f);
    if (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) sheetOut.push(`a focus box around "${f.textContent.trim().slice(0, 40)}"`);
  }
  return onlySheet ? sheetOut : [...out, ...sheetOut];
};
const SIZES = { "": { width: 1120, height: 720, deviceScaleFactor: 1 } };
async function shoot(look, name, sc, { size = SIZES[""], page: sheet = null, query = "", suffix = "", phoneStep = null, openFile = null, press = null, words = null, agentsStep = null } = {}) {
  if (only && !`${look}--${name}${suffix}`.includes(only)) return;
  current = sc;
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.deviceScaleFactor, timezoneId: "UTC", locale: "en-US", colorScheme: "dark" });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(sc.now);
  await page.goto(`${base}/app?look=${look}${query}#token=example-token`);
  await page.waitForFunction(() => document.getElementById("say").textContent !== "Loading…");
  await page.evaluate(() => document.fonts.ready);
  if (sheet) { await page.click(`button[data-page="${sheet}"]`); await page.waitForTimeout(450); }
  if (agentsStep) { await page.fill("#agents-q", "gpt-oss"); await page.click("form.find button"); await page.waitForTimeout(300); }
  if (agentsStep === "add") { await page.click('button[aria-label="Add OpenCode (groq/openai/gpt-oss-120b)"]'); await page.waitForTimeout(300); }
  if (sc.setup && !sc.setup.seen) await page.waitForSelector("#sheet-h", { timeout: 5000 });
  if (words) {
    await page.locator("details.words summary").first().click(); await page.locator("details.words[open] textarea").first().fill(words);
    // The answer, the box and Send fit in the window, above the glass bar, without scrolling inside the card.
    await page.waitForTimeout(200);
    const fit = await page.evaluate(() => {
      const send = [...document.querySelectorAll("details.words[open] button")].find((b) => b.textContent === "Send");
      if (!send) return "there is no Send";
      const item = send.closest(".card, .li"), first = item?.querySelector(".acts button") ?? send, bar = document.querySelector(".nav");
      const wide = getComputedStyle(document.querySelector(".cards")).position === "absolute" && !send.closest(".sheet");
      const s = send.getBoundingClientRect(), a = first.getBoundingClientRect();
      const room = wide && bar ? bar.getBoundingClientRect().top : innerHeight - (wide ? 0 : 88);
      if (wide && (s.bottom > room || a.top < 0)) return `Send is out of view (it ends at ${Math.round(s.bottom)}, the room at ${Math.round(room)})`;
      return s.bottom - a.top > room ? `the answer, the box and Send don't fit in the window together (${Math.round(s.bottom - a.top)}px for ${Math.round(room)}px)` : null;
    });
    if (fit) problems.push(`${look}--${name}${suffix}: ${fit}`);
  }
  if (openFile) {
    await page.locator("details.file summary", { hasText: openFile }).first().click(); await page.waitForSelector("details.file[open] ol.lines");
    // One scroll at a time: the list of files grows with the page, and only the opened file scrolls.
    const nested = await page.evaluate(() => [...document.querySelectorAll("#sheet-in .review .files")].filter((e) => e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).overflowY !== "visible").length);
    if (nested) problems.push(`${look}--${name}${suffix}: the list of changed files scrolls inside the page, around the opened file`);
  }
  if (press) { await page.getByRole("button", { name: press, exact: true }).first().click(); await page.waitForTimeout(300); }
  await page.waitForTimeout(400);
  const file = join(out, `${look}--${name}${suffix}.png`);
  if (phoneStep) {
    // The step in progress is in view: its question or words, its field and its buttons, none cut off.
    const out = await page.evaluate(() => {
      const box = document.querySelector("#sheet-in .phone"), sheet = document.getElementById("sheet-in");
      if (!box) return ["the setup isn't shown"];
      const view = sheet.getBoundingClientRect(), bad = [];
      for (const e of box.querySelectorAll("input, button, [role=status]")) { const r = e.getBoundingClientRect(); if (r.top < view.top - 1 || r.bottom > view.bottom + 1) bad.push(`"${e.textContent || e.getAttribute("aria-label") || e.tagName}" is out of view`); }
      return bad;
    });
    for (const o of out) problems.push(`${look}--${name}${suffix}: ${o}`);
    if (phoneStep === "working") { const before = phoneAsked; await page.waitForTimeout(3500); if (phoneAsked <= before) problems.push(`${look}--${name}${suffix}: while a step is working, the page doesn't ask again`); }
  }
  await page.screenshot({ path: file });
  // A message with Undo is one row: the button beside the words, not under them.
  const under = await page.evaluate(() => { const t = document.getElementById("toast"), u = t?.querySelector(".undo"); if (!u) return null; const a = t.getBoundingClientRect(), b = u.getBoundingClientRect(); return Math.abs((a.top + a.bottom - b.top - b.bottom) / 2) > 2 ? t.textContent : null; });
  if (under) problems.push(`${look}--${name}${suffix}: Undo is not beside the words of "${under}"`);
  // What is happening now (D-364): short lines, each on one line, at the normal size and in the panel.
  if (size === SIZES[""] || query.includes("panel=1")) {
    // A line runs onto a second one when the box of its words is much higher than the box of its first letter.
    const wraps = await page.evaluate(() => [...document.querySelectorAll("#detail .doing:not(.para)")].filter((l) => {
      const t = l.firstChild; if (!t || !t.length) return false;
      const one = document.createRange(); one.setStart(t, 0); one.setEnd(t, 1);
      const all = document.createRange(); all.selectNodeContents(l);
      return all.getBoundingClientRect().height > one.getBoundingClientRect().height * 1.6;
    }).map((l) => l.textContent));
    for (const w of wraps) problems.push(`${look}--${name}${suffix}: "${w}" under the sentence runs onto a second line`);
    const cut = await page.evaluate(() => [...document.querySelectorAll("#detail .doing:not(.para)")].filter((l) => l.scrollWidth > l.clientWidth + 1).map((l) => `${l.textContent} (${l.clientWidth}px wide)`));
    for (const c of cut) problems.push(`${look}--${name}${suffix}: "${c}" under the sentence is cut off`);
    // Under the sentence, one below the other: each starts where the one before it ends.
    const placed = await page.evaluate(() => { let low = document.getElementById("say").getBoundingClientRect().bottom; return [...document.querySelectorAll("#detail .doing")].filter((l) => { const r = l.getBoundingClientRect(), bad = r.height < 8 || r.top < low - 1; low = Math.max(low, r.bottom); return bad; }).map((l) => l.textContent); });
    for (const c of placed) problems.push(`${look}--${name}${suffix}: "${c}" is not in its place under the sentence`);
  }
  // The first start's sheet covers the scene, so there only the sheet is checked.
  const firstStart = Boolean(sc.setup && !sc.setup.seen);
  if (!sheet) for (const p of await page.evaluate(check, firstStart)) problems.push(`${look}--${name}${suffix}: ${p}`);
  // Text that is an object turned into words ("[object HTMLElement]", found by hand in "What was checked"),
  // anywhere on the page, closed details included.
  if (await page.evaluate(() => document.body.textContent.includes("[object "))) problems.push(`${look}--${name}${suffix}: the page shows "[object …]" where words belong`);
  // "Skip to what is going on" shows only for the Tab key, not when the window gets focus by itself.
  if (!sheet && !firstStart && !query && !suffix) {
    const top = () => page.evaluate(() => document.querySelector(".skip").getBoundingClientRect().bottom);
    await page.evaluate(() => document.querySelector(".skip").focus());
    if (await top() > 0) problems.push(`${look}--${name}: "Skip to what is going on" shows when the page is focused without the Tab key`);
    // A fresh page, so that Tab starts from the top and lands on the link.
    await page.reload();
    await page.waitForFunction(() => document.getElementById("say").textContent !== "Loading…");
    await page.keyboard.press("Tab");
    if (await top() <= 0) problems.push(`${look}--${name}: "Skip to what is going on" doesn't show for the Tab key`);
  }
  // A page's card scrolls inside its round corners, with a thin scrollbar in the card's own colours.
  if (sheet) for (const p of await page.evaluate(() => {
    const out = [], card = document.getElementById("sheet"), inner = document.getElementById("sheet-in");
    if (/auto|scroll/.test(getComputedStyle(card).overflowY)) out.push("the card itself scrolls, so its scrollbar runs into the round corners");
    const cs = getComputedStyle(inner);
    if (!/auto|scroll/.test(cs.overflowY)) out.push("the card's content doesn't scroll");
    if (cs.scrollbarWidth !== "thin" || cs.scrollbarColor === "auto") out.push("the scrollbar isn't thin and in the card's colours");
    const cr = card.getBoundingClientRect(), ir = inner.getBoundingClientRect(), radius = parseFloat(getComputedStyle(card).borderTopRightRadius);
    // Where the scrollbar runs (8 pixels in from the right), the corner's curve takes this much height.
    const curve = radius - Math.sqrt(Math.max(0, radius * radius - (radius - 8) ** 2));
    if (ir.top - cr.top < curve || cr.bottom - ir.bottom < curve) out.push("the scrollbar reaches into the card's round corners");
    return out;
  })) problems.push(`${look}--${name}--${sheet}: ${p}`);
  // Short bars have a name, on hover and for the keyboard (found by hand: none at all), and "Check again" on the
  // first start says when it looked.
  if (!sheet && !query && name === "idle-noon-short-job") for (const p of await (async () => {
    const out = [];
    // Walked with the arrow key from now to the start, every bar is said once at least, the short one too.
    await page.focus("#lens");
    const said = new Set();
    for (let i = 0; i < 160; i++) {
      await page.keyboard.press("ArrowLeft");
      said.add(await page.evaluate(() => document.getElementById("say").textContent));
    }
    for (const [agent, goal] of [["Codex", "Rename the settings page"], ["Claude Code", "Rename the settings page"], ["Claude Code", "Fix the sign-in page"]]) {
      if (![...said].some((t) => t.startsWith(`${agent} was working on “${goal}”`))) out.push(`the keyboard skips the bar of ${agent} on "${goal}"`);
    }
    const seg = await page.evaluate(() => { const s = [...document.querySelectorAll(".seg")].find((x) => !x.textContent.trim()); if (!s) return null; const r = s.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    if (seg) {
      await page.mouse.move(seg.x, seg.y);
      await page.waitForTimeout(150);
      const tip = await page.evaluate(() => { const h = document.getElementById("hover"); return h && !h.hidden ? h.textContent : ""; });
      if (!tip) out.push("a short bar shows no name on hover");
      const cut = await page.evaluate(() => { const r = document.getElementById("hover").getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; });
      if (tip && cut) out.push("the name of a bar is cut off at the window's edge");
      const unseen = await page.evaluate(() => { const s = document.createElement("div"); s.className = "seg a-gone"; document.getElementById("track").append(s); const c = getComputedStyle(s).backgroundColor; s.remove(); return c === "rgba(0, 0, 0, 0)"; });
      if (unseen) out.push("the work of an agent that is no longer set up can't be seen on the timeline");
    }
    return out;
  })()) problems.push(`${look}--${name}: ${p}`);
  // A folder without git (found reading the README as a desktop-app user): the card says why, and what Set it up
  // commits and leaves out.
  if (name === "limit-no-git-afternoon" && !sheet && !query && !suffix) for (const p of await page.evaluate(() => {
    const out = [], card = [...document.querySelectorAll("#cards .card")].find((c) => /shop-site/.test(c.textContent));
    if (!card) return ["no card for the session stopped in a folder without git"];
    if (!/has to be a git project first/.test(card.textContent)) out.push("the card doesn't say why the folder has to be a git project");
    if (![...card.querySelectorAll("button")].some((b) => b.textContent === "Set it up")) out.push("no Set it up button");
    if (!/saves its 3 files/.test(card.textContent) || !/\.env: it looks like a secret/.test(card.textContent)) out.push("Set it up doesn't show what it commits and leaves out");
    // Something is left out, so `git add -A` wouldn't be the same: no commands to copy, only the button.
    if (card.querySelectorAll("button.copy").length) out.push("commands to copy, though they would commit what the button leaves out");
    return out;
  })) problems.push(`${look}--${name}: ${p}`);
  if (name === "first-start" && !sheet && !query && !suffix) {
    await page.getByRole("button", { name: "Check again" }).click().catch(() => {});
    await page.waitForTimeout(400);
    if (!(await page.evaluate(() => /Looked at /.test(document.getElementById("sheet")?.textContent ?? "")))) problems.push(`${look}--${name}: "Check again" gives no sign that it looked`);
  }
  // A message leaves what is on the open page free: with Undo it stays for 10 seconds, over "Show dismissed".
  if (sheet && await page.evaluate(() => {
    const t = document.getElementById("toast"), was = t.textContent;
    t.textContent = "Left out of the list. Nothing was deleted.";
    const covers = t.getBoundingClientRect().top < document.querySelector("#sheet .sheet-in").getBoundingClientRect().bottom;
    t.textContent = was;
    return covers;
  })) problems.push(`${look}--${name}--${sheet}: a message covers the bottom of the page`);
  // In a small window an open page is as wide as the window: what it reaches over it steps back, never cut in half.
  if (sheet && (size.width <= 820 || size.height <= 600)) for (const p of await page.evaluate(() => {
    const out = [], sh = document.getElementById("sheet").getBoundingClientRect();
    for (const e of document.querySelectorAll("#home > *")) {
      if (e.hidden || !e.textContent.trim() || getComputedStyle(e).visibility === "hidden") continue;
      const r = document.createRange(); r.selectNodeContents(e); const w = r.getBoundingClientRect();
      if (w.bottom > sh.top + 1 && w.top < sh.bottom) out.push(`the open page covers part of "${e.textContent.trim().slice(0, 40)}"`);
    }
    return out;
  })) problems.push(`${look}--${name}${suffix}: ${p}`);
  // In a narrow window the name of a finished task has its row to itself (beside the buttons it had one word a line).
  if (sheet === "finished" && size.width <= 620) for (const p of await page.evaluate(() => [...document.querySelectorAll("#sheet .li.done")].filter((li) => li.querySelector("b") && li.querySelector("b").getBoundingClientRect().width < li.getBoundingClientRect().width * 0.9).map((li) => `the name "${li.querySelector("b").firstChild.textContent}" uses ${Math.round((100 * li.querySelector("b").getBoundingClientRect().width) / li.getBoundingClientRect().width)}% of its row`))) problems.push(`${look}--${name}${suffix}: ${p}`);
  // "What was checked" uses the whole width of its row, with the buttons above it (found by hand: under half).
  if (sheet === "finished") for (const p of await page.evaluate(() => {
    const out = [];
    for (const d of document.querySelectorAll("#sheet .li details")) {
      d.open = true;
      const li = d.closest(".li").getBoundingClientRect(), r = d.getBoundingClientRect(), acts = d.closest(".li").querySelector(".acts")?.getBoundingClientRect();
      if (r.width < li.width * 0.9) out.push(`"What was checked" uses ${Math.round((100 * r.width) / li.width)}% of its row's width`);
      if (acts && acts.top > r.top) out.push(`the buttons of a finished task are below "What was checked"`);
      d.open = false;
    }
    return out;
  })) problems.push(`${look}--${name}--finished: ${p}`);
  // Home goes back to now (found by hand: after the lens was dragged, the big clock kept the old time, also after
  // another page and Home), and a time in the past is marked as one.
  if (!sheet && !query && name === "running-night") for (const p of await (async () => {
    const out = [], now = await page.evaluate(() => document.getElementById("time-hm").textContent);
    await page.focus("#lens");
    for (let i = 0; i < 3; i++) await page.keyboard.press("PageDown");
    const past = await page.evaluate(() => ({ hm: document.getElementById("time-hm").textContent, marked: document.getElementById("time").classList.contains("past"), when: document.getElementById("time-when")?.textContent ?? "" }));
    if (past.hm === now) out.push("the lens didn't move to an earlier time");
    else if (!past.marked || !past.when) out.push("a time in the past isn't marked as one");
    await page.click('button[data-page="finished"]'); await page.waitForTimeout(300);
    await page.click('button[data-page="home"]'); await page.waitForTimeout(300);
    const back = await page.evaluate(() => ({ hm: document.getElementById("time-hm").textContent, marked: document.getElementById("time").classList.contains("past") }));
    if (back.hm !== now || back.marked) out.push(`Home didn't bring the clock back to now (${back.hm}, not ${now})`);
    return out;
  })()) problems.push(`${look}--${name}: ${p}`);
  // The panel by the clock (found by hand: two scroll bars, and "Open cli-baton" dark on dark): it asks to be as
  // high as what is in it, and at that height nothing scrolls; its main button stands out from the sky.
  if (query.includes("panel=1")) {
    const want = await page.evaluate(() => Number(document.documentElement.dataset.panelHeight || 0));
    if (!want) problems.push(`${look}--${name}${suffix}: the panel doesn't say how high it wants to be`);
    else {
      await page.setViewportSize({ width: size.width, height: want });
      await page.waitForTimeout(200);
      for (const p of await page.evaluate(() => {
        const out = [], el = document.scrollingElement, app = document.querySelector(".app");
        if (el.scrollHeight > el.clientHeight + 1) out.push(`at the height it asks for, the panel still scrolls (${el.scrollHeight} > ${el.clientHeight})`);
        if (el.scrollWidth > el.clientWidth + 1) out.push("the panel scrolls sideways");
        if (/auto|scroll/.test(getComputedStyle(app).overflowY)) out.push("the panel has a scroll bar of its own inside the page's");
        const lum = (c) => { const [r, g, b] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map((x) => { const v = Number(x) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const btn = getComputedStyle(document.getElementById("panel-open")).backgroundColor, sky = getComputedStyle(document.body).backgroundColor;
        const [a, b] = [lum(btn), lum(sky)].sort((x, y) => y - x), ratio = (a + 0.05) / (b + 0.05);
        if (ratio < 3) out.push(`"Open cli-baton" stands out from the sky by ${ratio.toFixed(1)}:1, under 3:1`);
        return out;
      })) problems.push(`${look}--${name}${suffix}: ${p}`);
    }
  }
  shots.push(file);
  await ctx.close();
}
const all = scenarios();
for (const look of looks) {
  for (const [name, sc] of Object.entries(all)) await shoot(look, name, sc);
  for (const p of ["finished", "agents", "settings"]) await shoot(look, "running-night", all["running-night"], { page: p, suffix: `--${p}` });
  // Agents (D-399): who finishes tasks, at 380 px wide and with the text at 200% in a small window; nobody yet; a
  // model found in OpenCode; and what came back from one that didn't answer.
  for (const [suffix, size] of [["--agents--380", { width: 380, height: 720, deviceScaleFactor: 1 }], ["--agents--200pc-small", { width: 560, height: 420, deviceScaleFactor: 2 }]]) await shoot(look, "running-night", all["running-night"], { page: "agents", suffix, size });
  await shoot(look, "running-night", { ...all["running-night"], agentsOrder: AGENTS.nobody }, { page: "agents", suffix: "--agents--nobody" });
  await shoot(look, "running-night", all["running-night"], { page: "agents", suffix: "--agents--found", agentsStep: "find" });
  await shoot(look, "running-night", all["running-night"], { page: "agents", suffix: "--agents--said", agentsStep: "add" });
  // Phone messages in Settings (D-366): set up, each step of a setup, and a test message that failed.
  // Phone messages in Settings (D-366): off, set up, each step of a setup, still working, and a failed test message;
  // the step is in view (question, field and buttons), at the normal size and in the small window at 200%.
  for (const size of [SIZES[""], { width: 560, height: 420, deviceScaleFactor: 2 }]) for (const k of ["none", "telegram", "asking", "working", "number", "failed"]) {
    await shoot(look, "running-night", { ...all["running-night"], phone: PHONE[k] }, { page: "settings", suffix: `--settings--phone-${k}${size === SIZES[""] ? "" : "--200pc-small"}`, size, phoneStep: PHONE[k].setup ? k : null });
  }
  await shoot(look, "dismissed-noon", all["dismissed-noon"], { page: "finished", suffix: "--finished" });
  // Not this way (D-365), open with words typed: on a question, and on finished work in the small window at 200%.
  await shoot(look, "tests-changed", all["tests-changed"], { suffix: "--words", words: "Keep the plus sign on refunds only; zero has no sign." });
  await shoot(look, "tests-changed", all["tests-changed"], { suffix: "--words--200pc-small", size: { width: 560, height: 420, deviceScaleFactor: 2 }, words: "Keep the plus sign on refunds only; zero has no sign." });
  await shoot(look, "finished-morning", all["finished-morning"], { page: "finished", suffix: "--finished--words--200pc-small", size: { width: 560, height: 420, deviceScaleFactor: 2 }, words: "Put the date under the price, not beside it." });
  // A changed file opened in Review (D-363): at the normal size, in the small window and at 200%.
  await shoot(look, "needs-you-morning", all["needs-you-morning"], { page: "finished", suffix: "--finished--file", openFile: "src/reports/export.js" });
  await shoot(look, "needs-you-morning", all["needs-you-morning"], { page: "finished", suffix: "--finished--file--200pc-small", size: { width: 560, height: 420, deviceScaleFactor: 2 }, openFile: "src/reports/export.js" });
  for (const n of ["kept-morning", "keep-halfway", "keep-stopped"]) await shoot(look, n, all[n], { page: "finished", suffix: "--finished" });
  for (const n of ["keep-refused", "keep-done"]) await shoot(look, n, all[n], { page: "finished", suffix: "--finished--pressed", press: "Keep it" });
  await shoot(look, "keep-done", all["keep-done"], { page: "finished", suffix: "--finished--pressed--narrow", press: "Keep it", size: { width: 470, height: 560, deviceScaleFactor: 2 } });
  await shoot(look, "running-night", all["running-night"], { size: { width: 560, height: 420, deviceScaleFactor: 2 }, suffix: "--200pc-small" });
  // A narrow window, as wide as half of a small screen.
  for (const page of [null, "finished"]) await shoot(look, "finished-just-now", all["finished-just-now"], { page, size: { width: 470, height: 560, deviceScaleFactor: 2 }, suffix: `${page ? "--finished" : ""}--narrow` });
  await shoot(look, "finished-morning", all["finished-morning"], { query: "&solid=1", suffix: "--solid" });
  // The panel by the clock, at the size the app opens it (380 by 460).
  for (const n of ["running-night", "running-quiet", "needs-you-morning"]) await shoot(look, n, all[n], { size: { width: 380, height: 460, deviceScaleFactor: 1 }, query: "&panel=1", suffix: "--panel" });
}
// Keyboard, screen reader and Windows' high contrast (forced colours), for each look: every page, the first
// start and the panel with the keyboard alone; what a screen reader reads, saved as text for each page.
const focusInfo = () => {
  const e = document.activeElement;
  if (!e || e === document.body) return null;
  // The same control again means the Tab key has gone all the way round; two controls with the same words don't.
  const again = window.walked?.has(e) ?? false;
  (window.walked ??= new WeakSet()).add(e);
  const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
  const label = e.getAttribute("aria-label") || (e.getAttribute("aria-labelledby") && document.getElementById(e.getAttribute("aria-labelledby"))?.textContent) || e.textContent || e.getAttribute("title") || "";
  const ring = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none";
  const id = e.id || e.dataset.page || `${e.tagName.toLowerCase()}:${label.trim().slice(0, 30)}${e.getAttribute("href") ? ` (${e.getAttribute("href")})` : ""}`;
  return { id, again, name: label.trim().replace(/\s+/g, " ").slice(0, 60), seen: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth, ring };
};
const reachable = () => [...document.querySelectorAll("button, a[href], input, textarea, select, summary, [role=slider], [role=switch], [tabindex='0']")]
  .filter((e) => { if (e.disabled || e.closest("[hidden]") || !e.checkVisibility()) return false; const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; })
  .map((e) => { const label = e.getAttribute("aria-label") || e.textContent || ""; return e.id || e.dataset.page || `${e.tagName.toLowerCase()}:${label.trim().slice(0, 30)}${e.getAttribute("href") ? ` (${e.getAttribute("href")})` : ""}`; });
async function walk(page, where, max = 300) {
  const seen = new Map();
  await page.evaluate(() => { window.walked = new WeakSet(); document.activeElement?.blur(); window.scrollTo(0, 0); });
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const f = await page.evaluate(focusInfo);
    if (!f) continue;
    if (f.again) break;
    if (seen.has(f.id)) continue;
    seen.set(f.id, f);
    if (!f.name) problems.push(`${where}: a control the Tab key reaches has no name for a screen reader (${f.id})`);
    if (!f.seen) problems.push(`${where}: the Tab key reaches "${f.name || f.id}", which is off the screen`);
    if (!f.ring) problems.push(`${where}: "${f.name || f.id}" shows no focus ring`);
  }
  if (seen.size < 3) console.error(`${where}: the Tab key reached ${seen.size} control(s): ${[...seen.keys()].join(", ") || "none"}; focus now on ${await page.evaluate(() => document.activeElement?.outerHTML?.slice(0, 120))}`);
  for (const id of await page.evaluate(reachable)) if (!seen.has(id)) problems.push(`${where}: the Tab key never reaches "${id}"`);
  return seen;
}
async function access(look) {
  const sc = scenarios(), size = SIZES[""];
  for (const forced of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, timezoneId: "UTC", locale: "en-US", colorScheme: "dark", forcedColors: forced ? "active" : "none" });
    const page = await ctx.newPage();
    const open = async (name, query = "") => {
      current = sc[name];
      await page.clock.setFixedTime(current.now);
      // A fresh load each time: the same address with only its #token would not reload the page.
      await page.goto("about:blank");
      await page.goto(`${base}/app?look=${look}${query}#token=example-token`);
      await page.waitForFunction(() => document.getElementById("say").textContent !== "Loading…");
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
    };
    const tag = forced ? "high contrast" : "keyboard";
    if (!forced) {
      // Every page, with the keyboard alone: Home, then each page from the bar and back with Escape.
      await open("needs-you-morning");
      await walk(page, `${look} ${tag}: Home`);
      writeFileSync(join(out, `${look}--reader--home.txt`), await page.locator("body").ariaSnapshot());
      for (const name of ["finished", "agents", "settings"]) {
        await page.focus(`button[data-page="${name}"]`);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(450);
        const at = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
        if (at !== "sheet-h") problems.push(`${look} ${tag}: opening ${name} with Enter leaves the focus on ${at}, not on the page's title`);
        await walk(page, `${look} ${tag}: ${name}`);
        // And with everything on the page that unfolds unfolded: what a fold hides isn't reached, so it is walked open too.
        if (await page.evaluate(() => { const all = [...document.querySelectorAll("#sheet-in details")]; for (const d of all) d.open = true; return all.length > 0; })) {
          await page.waitForTimeout(150);
          await walk(page, `${look} ${tag}: ${name}, unfolded`, 120);
        }
        writeFileSync(join(out, `${look}--reader--${name}.txt`), await page.locator("body").ariaSnapshot());
        await page.keyboard.press("Escape");
        await page.waitForTimeout(350);
        const back = await page.evaluate(() => ({ open: !document.getElementById("sheet").hidden, at: document.activeElement?.dataset?.page ?? document.activeElement?.id ?? null }));
        if (back.open) problems.push(`${look} ${tag}: Escape doesn't close ${name}`);
        else if (back.at !== name) problems.push(`${look} ${tag}: after Escape on ${name}, the focus is on ${back.at ?? "nothing"}, not on the button that opened it`);
      }
      // Changing who finishes tasks (D-399): the focus stays with the agent you move, also when it is first and its "Up"
      // is off, and is never lost when the button you pressed is gone.
      await open("running-night");
      await page.focus('button[data-page="agents"]');
      await page.keyboard.press("Enter");
      await page.waitForTimeout(450);
      for (const [pressed, want] of [["Move Codex up", "Move Codex down"], ["Move Codex down", "Move Codex down"], ["Leave Codex out", null], ["Add Pi", null]]) {
        await page.focus(`#sheet button[aria-label="${pressed}"]`);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(300);
        const on = await page.evaluate(() => (document.getElementById("sheet-in").contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent : null));
        if (!on || (want && on !== want)) problems.push(`${look} ${tag}: after "${pressed}" the focus is on ${on ? `"${on}"` : "nothing in the page"}${want ? `, not on "${want}"` : ""}`);
      }
      await open("first-start");
      await page.waitForSelector("#sheet-h", { timeout: 5000 });
      await walk(page, `${look} ${tag}: first start`);
      writeFileSync(join(out, `${look}--reader--first-start.txt`), await page.locator("body").ariaSnapshot());
      await page.setViewportSize({ width: 380, height: 460 });
      await open("running-night", "&panel=1");
      await walk(page, `${look} ${tag}: panel`);
      writeFileSync(join(out, `${look}--reader--panel.txt`), await page.locator("body").ariaSnapshot());
      // A refresh while someone reads: what they opened stays open, and a list stays where they scrolled it.
      const refresh = async () => { await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await page.waitForTimeout(500); };
      await page.setViewportSize({ width: size.width, height: size.height });
      await open("finished-morning");
      await page.click('button[data-page="finished"]');
      await page.waitForTimeout(450);
      await page.click("#sheet-in details summary");
      await page.evaluate(() => { document.getElementById("sheet-in").scrollTop = 40; });
      const read = () => page.evaluate(() => ({ open: document.querySelector("#sheet-in details").open, top: document.getElementById("sheet-in").scrollTop }));
      const reading = await read();
      await refresh();
      const later = await read();
      if (!reading.open || !later.open) problems.push(`${look} ${tag}: "What was checked" closes by itself at a refresh`);
      if (later.top !== reading.top) problems.push(`${look} ${tag}: the page moves from ${reading.top}px to ${later.top}px at a refresh`);
      // An opened file stays open at a refresh, scrolled where it was (D-363).
      await page.locator("details.file summary", { hasText: "src/reports/export.js" }).first().click();
      await page.waitForSelector("details.file[open] ol.lines");
      await page.addStyleTag({ content: ".li .review .diff { max-height: 80px !important; }" });
      await page.evaluate(() => { document.querySelector("details.file[open] .diff").scrollTop = 30; });
      const fileAt = await page.evaluate(() => document.querySelector("details.file[open] .diff")?.scrollTop);
      await refresh();
      const fileNow = await page.evaluate(() => ({ open: Boolean(document.querySelector("details.file[open] ol.lines")), top: document.querySelector("details.file[open] .diff")?.scrollTop }));
      if (!fileNow.open) problems.push(`${look} ${tag}: an opened file closes or empties at a refresh`);
      else if (fileAt && fileNow.top !== fileAt) problems.push(`${look} ${tag}: an opened file's lines move from ${fileAt}px to ${fileNow.top}px at a refresh`);
      // Keep it (D-362): "Do it by hand" stays open, and the focus stays on Keep it, at a refresh.
      await page.click("#sheet-in details.byhand summary");
      await page.focus("#sheet-in .acts button");
      const keepAt = await page.evaluate(() => document.activeElement?.textContent);
      await refresh();
      if (!(await page.evaluate(() => document.querySelector("#sheet-in details.byhand")?.open))) problems.push(`${look} ${tag}: "Do it by hand" closes by itself at a refresh`);
      if (keepAt !== "Keep it" || (await page.evaluate(() => document.activeElement?.textContent)) !== "Keep it") problems.push(`${look} ${tag}: Keep it ${keepAt !== "Keep it" ? "isn't the first button of finished work" : "loses the focus at a refresh"}`);
      // A refusal stays beside the button, through refreshes, while it holds.
      await open("keep-refused");
      await page.click('button[data-page="finished"]');
      await page.waitForTimeout(450);
      await page.getByRole("button", { name: "Keep it", exact: true }).first().click();
      await page.waitForTimeout(400);
      const said = () => page.evaluate(() => document.querySelector("#sheet-in .refused")?.textContent ?? null);
      const refusedText = await said();
      await refresh(); await refresh();
      if (!refusedText || (await said()) !== refusedText) problems.push(`${look} ${tag}: a refused Keep it ${refusedText ? "loses its reason at a refresh" : "doesn't say why beside the button"}`);
      // Not this way (D-365): typing goes on through a refresh (the words, the focus and the caret stay), and a send
      // that fails keeps the words.
      await open("finished-morning");
      await page.click('button[data-page="finished"]');
      await page.waitForTimeout(450);
      await page.locator("#sheet-in details.words summary").first().click();
      const box = "#sheet-in details.words[open] textarea";
      await page.locator(box).first().fill("Put the date under the price");
      await page.evaluate((b) => { const t = document.querySelector(b); t.focus(); t.setSelectionRange(8, 12); }, box);
      await refresh();
      const typed = await page.evaluate((b) => { const t = document.querySelector(b); return t && { value: t.value, focused: document.activeElement === t, caret: [t.selectionStart, t.selectionEnd] }; }, box);
      if (!typed || typed.value !== "Put the date under the price") problems.push(`${look} ${tag}: what was typed in "Not this way" is gone after a refresh (${typed?.value ?? "the box closed"})`);
      else if (!typed.focused || typed.caret.join() !== "8,12") problems.push(`${look} ${tag}: typing in "Not this way" loses ${typed.focused ? `the caret (${typed.caret.join("-")})` : "the focus"} at a refresh`);
      await page.locator("#sheet-in details.words[open] button", { hasText: "Send" }).first().click();
      await page.waitForTimeout(400);
      if ((await page.evaluate((b) => document.querySelector(b)?.value, box)) !== "Put the date under the price") problems.push(`${look} ${tag}: a send that failed lost the words in "Not this way"`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(350);
      await open("tests-changed");
      const list = () => page.evaluate(() => { const c = document.querySelector("#cards .changes"); return c ? c.scrollTop : null; });
      await page.addStyleTag({ content: ".changes { max-height: 60px !important; }" });
      await page.evaluate(() => { const c = document.querySelector("#cards .changes"); if (c) c.scrollTop = 25; });
      const listAt = await list(), first = "#cards .acts button";
      await page.focus(first);
      await refresh();
      if (!(await page.evaluate((s) => document.activeElement === document.querySelector(s), first))) problems.push(`${look} ${tag}: a card's button loses the focus at a refresh`);
      if (!listAt || (await list()) !== listAt) problems.push(`${look} ${tag}: the list of changed tests goes from ${listAt}px to ${await list()}px at a refresh`);
    } else {
      // Windows' high contrast: its colours replace the page's, so the scene can't sit behind the words, and
      // every button needs an edge of its own.
      for (const name of ["running-night", "needs-you-morning", "finished-morning"]) {
        await open(name);
        const found = await page.evaluate(() => {
          const out = [], sky = document.getElementById("sky"), cs = getComputedStyle(sky);
          if (cs.display !== "none" && cs.visibility !== "hidden" && parseFloat(cs.opacity) > 0) out.push("the painted scene still shows behind the words");
          for (const b of document.querySelectorAll("button")) {
            const r = b.getBoundingClientRect(), s = getComputedStyle(b);
            if (!r.width || b.closest("[hidden]")) continue;
            const edge = ["Top", "Right", "Bottom", "Left"].some((k) => parseFloat(s[`border${k}Width`]) > 0 && s[`border${k}Style`] !== "none");
            if (!edge) out.push(`the button "${(b.getAttribute("aria-label") || b.textContent).trim().slice(0, 30)}" has no edge`);
          }
          return [...new Set(out)];
        });
        for (const f of found) problems.push(`${look} ${tag}: ${name}: ${f}`);
        await page.screenshot({ path: join(out, `${look}--${name}--high-contrast.png`) });
      }
    }
    await ctx.close();
  }
}
if (!only) for (const look of looks) await access(look);

await browser.close();
server.close();
console.log(`${shots.length} screenshots in ${out}`);
if (problems.length) { console.error(`Layout checks failed:\n${problems.join("\n")}`); process.exit(1); }
console.log("checked: the lens stays in the window and off the hours, nothing covers the moon or the sun, the bar leaves the timeline free and has no card under it, no label is cut off, the house is off the line, the first start shows its buttons whole and no focus box on its title, the skip link shows only for the Tab key, and a page's card scrolls inside its round corners; every page, the first start and the panel work with the keyboard alone, and high contrast replaces the scene");
