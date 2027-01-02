// Settings (D-266): one list behind `cli-baton settings` and the dashboard's Settings page.
//
// Each value comes from the first of: a flag on the command line, an environment variable, the
// project's clibaton.config.json, your own settings file, the default. `settings` says which one it was.
//
// A project file comes with a cloned repository, so somebody else may have written it. It can make
// things stricter, never looser: it can't give agents more permissions, turn automatic takeover on, add
// a notification target (it has no setting for that) or raise the token limit. A looser value there is
// left out and said so. The settings that are about you (agents, notifications, quiet hours) aren't
// read from a project at all.
//
// Your own settings file holds only what you changed. Someone who changes nothing gets the defaults,
// which are what cli-baton did before there were settings.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, relative, sep, isAbsolute, delimiter } from "node:path";
import { defaultSharedDir } from "./state.js";
import { realPath } from "./locate.js";
import { readModelOrder, writeModelOrder } from "./model-order.js";

const PERMISSION_RANK = { safe: 0, auto: 1, full: 2 };
export const NOTIFY_EVENTS = ["done", "stuck", "waiting", "needs-review", "limit-soon"];

/**
 * Every setting. `project`: what a project file may do with it.
 *   "never"   not read from a project
 *   "any"     used as it is
 *   "tighten" used only when it is no looser than your own value (or the default)
 *   "add"     a list: the project's entries are added to yours
 * `unknown`: the value while yours can't be read (a damaged file, a typo in it): the strictest one.
 */
export const SETTINGS = [
  { name: "takeover", type: "bool", default: false, unknown: false, env: "CLI_BATON_TAKEOVER", project: "tighten",
    label: "Automatic takeover", help: "When Claude Code, Codex, Antigravity or OpenCode stops at its usage limit, the watcher starts a relay to finish the task (on: like watch --relay auto)." },
  { name: "agents", type: "list", default: [], project: "never", flag: "--on",
    label: "Agents, in order", help: "Which agents do the work, first one first. Empty: cli-baton chooses (the model you set in each CLI goes first). The same list as cli-baton models." },
  { name: "permissions", type: "choice", choices: ["safe", "auto", "full"], default: "auto", unknown: "safe", env: "CLI_BATON_PERMISSIONS", project: "tighten", flag: "--permissions",
    label: "Permission mode", help: "auto: Claude Code and Codex review risky commands themselves (a check, not a sandbox). safe: edits, your tests and read-only git. full: no checks at all." },
  { name: "switch-at", type: "percent", default: 85, env: "CLI_BATON_SWITCH_AT", project: "any", flag: "--switch-at",
    label: "Switch at", help: "Start the next turn on another agent once the current one has used this much of a usage window, and the watcher warns you at this point in a session you use. 100 turns both off." },
  { name: "hand-over", type: "choice", choices: ["off", "ask", "auto"], rank: { off: 0, ask: 1, auto: 2 }, default: "off", unknown: "off", env: "CLI_BATON_HAND_OVER", project: "tighten",
    label: "Hand over before the limit", help: "At hand-over-at, a Claude Code or Codex session you use can hand its task to another agent before it is cut off. off: only the warning. ask: the warning has a Hand over now button (Telegram, dashboard). auto: the session is asked to finish its step and stop, then the relay carries on. Needs takeover on, and another agent known to have room." },
  { name: "hand-over-at", type: "percent", default: 95, env: "CLI_BATON_HAND_OVER_AT", project: "any",
    label: "Hand over at", help: "How full a usage window is when the hand-over is offered (ask) or started (auto). 100 turns it off." },
  { name: "use-leftover", type: "bool", default: false, unknown: false, env: "CLI_BATON_USE_LEFTOVER", project: "tighten",
    label: "Use leftover usage", help: "Do the tasks you saved with cli-baton later on usage that would otherwise go unused: a 5-hour window about to reset with room left, while you aren't using that agent and its week isn't ahead of pace. Each as a relay on a branch of its own, never merged." },
  { name: "leftover-hours", type: "hours", default: null, env: "CLI_BATON_LEFTOVER_HOURS", project: "never",
    label: "Leftover hours", help: "Start tasks on leftover usage only between these times, like 01:00-07:00 (your computer's clock). none: any time." },
  { name: "token-limit", type: "count", default: null, env: "CLI_BATON_MAX_TOKENS", project: "tighten", flag: "--max-tokens",
    label: "Token limit", help: "A relay stops once it has used this many tokens. none: no limit." },
  { name: "notify-on", type: "list", choices: NOTIFY_EVENTS, default: ["done", "stuck", "waiting", "needs-review"], env: "CLI_BATON_NOTIFY_ON", project: "never",
    label: "Notify me about", help: "Which events send a phone message: done, stuck, waiting (for a usage reset), needs-review, limit-soon (a session you use is close to its limit)." },
  { name: "quiet-hours", type: "hours", default: null, env: "CLI_BATON_QUIET_HOURS", project: "never",
    label: "Quiet hours", help: "No phone messages between these times, like 22:00-07:00 (your computer's clock). none: any time." },
  { name: "screenshot", type: "bool", default: false, env: "CLI_BATON_SCREENSHOT", project: "never",
    label: "Pictures when done", help: "A done message on Telegram or Discord, and the dashboard, show up to three pictures of the page the work changed: before, after, and at phone size, taken with a Chrome, Edge or Chromium already installed (else Playwright). A project with no page gets the last lines of its final check. Never on ntfy. Off by default: a picture shows whatever is on that page." },
  { name: "keep-awake", type: "choice", choices: ["on", "plugged-in", "off"], default: "on", unknown: "on", env: "CLI_BATON_KEEP_AWAKE", project: "never",
    label: "Keep awake", help: "While a relay works, this computer doesn't go to sleep by itself (the screen may still turn off). plugged-in: only on mains power. Not while it waits for a usage reset. Closing a laptop's lid still puts it to sleep." },
  { name: "pass-on", type: "choice", choices: ["all", "files", "off"], rank: { off: 0, files: 1, all: 2 }, default: "all", unknown: "off", env: "CLI_BATON_PASS_ON", project: "tighten",
    label: "Pass on with a session", help: "What the next agent gets besides the conversation. all: the pictures you sent, the agent's temp files, and the notes Claude Code keeps about the project (not those about you). files: pictures and files, no notes. off: only the conversation. Copies stay in the project's .clibaton folder, with keys removed from text." },
  { name: "never-touch", type: "paths", default: [], env: "CLI_BATON_NEVER_TOUCH", project: "add",
    label: "Never touch", help: "Folders cli-baton never takes over or works in. A path inside a project (like secrets/ or infra/prod) is a folder the agents may not change there." }
];

const BY_NAME = new Map(SETTINGS.map((s) => [s.name, s]));
export const settingNamed = (name) => BY_NAME.get(String(name ?? "").toLowerCase()) ?? null;

/** Where your own settings live. Not the state folder: on a Mac that is in Caches, which the system may empty. */
export function configDir(env = process.env, platform = process.platform) {
  if (env.CLI_BATON_CONFIG_DIR) return env.CLI_BATON_CONFIG_DIR;
  // %APPDATA% is private to each Microsoft Store app (Claude desktop among them), so like the state (D-192), not there.
  if (platform === "win32") return join(env.USERPROFILE || homedir(), ".cli-baton", "config");
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "cli-baton");
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "cli-baton");
}

export const settingsFile = (env = process.env) => join(configDir(env), "settings.json");

/**
 * What to say when your settings file is there but can't be read, or null. What you chose is unknown then
 * (which folders to stay out of, for one), so nothing starts by itself and nothing overwrites the file.
 */
export function settingsBroken(env = process.env) {
  const file = settingsFile(env), why = whyUnreadable(file);
  return why && `Your settings file ${file} can't be read (${why}), so cli-baton doesn't know which folders to stay out of. Until that is fixed it starts no work, and agents get safe permissions. Fix the file, or start over with \`cli-baton settings reset --all\` (the old one is kept next to it).`;
}

/** Why a JSON file of the config folder can't be read, or null: it can, or it isn't there. Never its text. */
export function whyUnreadable(file) {
  try {
    const j = JSON.parse(readFileSync(file, "utf8").replace(/^\ufeff/, ""));
    return j && typeof j === "object" && !Array.isArray(j) ? null : "it holds no settings";
  } catch (e) { return e.code === "ENOENT" || e.code === "ENOTDIR" ? null : e.code ?? "it isn't valid JSON"; }
}

/** Reads a JSON file of the config folder: {} when it isn't there or can't be read. */
export function readJsonFile(file) {
  try { const j = JSON.parse(readFileSync(file, "utf8").replace(/^\ufeff/, "")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; }
}

/** Writes a file only you can read (on Windows, the folder is in your own profile). */
export function writePrivateFile(file, text) {
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * Your own settings as saved. The agents and their order are the list `cli-baton models` keeps (D-182),
 * so there is one list, not two.
 */
export function readUserSettings(env = process.env) {
  const all = readJsonFile(settingsFile(env));
  delete all.agents;
  const order = readModelOrder({ sharedDir: defaultSharedDir(env) })?.order;
  return order?.length ? { ...all, agents: order } : all;
}

/**
 * A value as typed (in a command, an environment variable or a file) → the setting's value, or throws an
 * Error that says what it takes.
 */
export function parseValue(s, raw) {
  const text = typeof raw === "string" ? raw.trim() : raw;
  const none = text == null || (typeof text === "string" && /^(?:|none|off|no limit)$/i.test(text));
  const bad = (what) => { throw new Error(`${s.name} takes ${what}`); };
  switch (s.type) {
    case "bool": {
      if (typeof text === "boolean") return text;
      if (/^(?:on|yes|true|1)$/i.test(String(text))) return true;
      if (/^(?:off|no|false|0)$/i.test(String(text))) return false;
      return bad("on or off");
    }
    case "choice": { const v = String(text ?? "").toLowerCase(); return s.choices.includes(v) ? v : bad(s.choices.join(", ")); }
    case "percent": { const n = Number(String(text ?? "").replace(/%$/, "")); return Number.isInteger(n) && n >= 1 && n <= 100 ? n : bad("a whole percent from 1 to 100, like 85 (100 turns it off)"); }
    case "count": { if (none) return null; const n = Number(String(text).replace(/[_,]/g, "")); return Number.isInteger(n) && n > 0 ? n : bad("a number of tokens, like 2000000, or none"); }
    case "hours": { if (none) return null; const m = /^(\d{1,2}):?(\d{2})\s*(?:-|to)\s*(\d{1,2}):?(\d{2})$/i.exec(String(text)); if (!m || +m[1] > 23 || +m[3] > 23 || +m[2] > 59 || +m[4] > 59 || (m[1] === m[3] && m[2] === m[4])) return bad("two times, like 22:00-07:00, or none"); const p = (h, mm) => `${String(+h).padStart(2, "0")}:${mm}`; return `${p(m[1], m[2])}-${p(m[3], m[4])}`; }
    case "list": case "paths": {
      const items = Array.isArray(text) ? text.map(String) : none ? [] : String(text).split(s.type === "paths" ? /\n|,|;/ : /[\s,]+/);
      const list = [...new Set(items.map((x) => x.trim()).filter(Boolean).map((x) => (s.type === "list" ? x.toLowerCase() : x)))];
      if (s.choices) { const wrong = list.filter((x) => !s.choices.includes(x)); if (wrong.length) bad(`a list of ${s.choices.join(", ")} (not ${wrong.join(", ")})`); }
      return list;
    }
    default: return text;
  }
}

/** How a value is shown: on/off, a list with commas, none. */
export function showValue(s, v) {
  if (v == null || (Array.isArray(v) && !v.length)) return s.name === "agents" ? "cli-baton chooses" : "none";
  if (s.type === "bool") return v ? "on" : "off";
  if (s.type === "percent") return `${v}%${v >= 100 ? " (off)" : ""}`;
  if (Array.isArray(v)) return v.join(", ");
  return String(v);
}

/** Whether `v` is no looser than `base`. */
function noLooser(s, v, base) {
  if (s.type === "bool") return v === false || base === true;                    // a project may turn takeover off, never on
  if (s.type === "choice") { const rank = s.rank ?? PERMISSION_RANK; return rank[v] <= rank[base]; }
  if (s.type === "count") return v != null && (base == null || v <= base);         // a lower token limit
  return true;
}

const LOOSER = { "use-leftover": "start tasks on leftover usage", "hand-over": "hand work over more readily than you chose", takeover: "turn automatic takeover on", permissions: "give agents more permissions than yours", "token-limit": "raise your token limit" };

/**
 * Every setting's value and where it came from.
 * @param {{flags?: object, env?: object, project?: object|null, projectFile?: string|null, user?: object, broken?: string|null}} o
 *   flags: { name: raw value } from the command line; project: the project file's top-level keys.
 * @returns {Array<{name, value, from: "flag"|"environment"|"project"|"user"|"default", shown, ignored?: string, setting}>}
 */
export function resolveSettings({ startup = false, flags = {}, env = process.env, project = null, projectFile = null, user, broken = user ? null : settingsBroken(env) } = {}) {
  const own = user ?? readUserSettings(env);
  return SETTINGS.map((s) => resolveOne(s, { startup, flags, env, project, projectFile, user: own, broken }));
}

function tryParse(s, raw) { try { return { ok: true, value: parseValue(s, raw) }; } catch (e) { return { ok: false, error: e.message }; } }

// `startup`: the watcher's startup entry has --relay (watch --install --relay). It turns takeover on where
// nothing else says; as a flag it beat your own "off" and a project's (D-289).
function resolveOne(s, { startup = false, flags, env, project, projectFile, user, broken = null }) {
  const problems = [];
  // Your own value, or the default: what a project is compared with.
  let value = broken ? s.unknown ?? s.default : s.default, from = "default";
  if (startup && !broken && s.name === "takeover") { value = true; from = "startup entry"; }
  if (user && Object.hasOwn(user, s.name)) { const p = tryParse(s, user[s.name]); if (p.ok) { value = p.value; from = "user"; } else { value = s.unknown ?? s.default; problems.push(`your settings file: ${p.error}`); } }
  let ignored;
  const raw = project && Object.hasOwn(project, s.name) ? project[s.name] : undefined;
  if (raw !== undefined && s.project !== "never") {
    const p = tryParse(s, raw), where = projectFile ?? "the project's clibaton.config.json";
    if (!p.ok) problems.push(`${where}: ${p.error}`);
    else if (s.project === "add") { const more = p.value.filter((x) => !value.includes(x)); if (more.length) { value = [...value, ...more]; from = from === "default" ? "project" : `${from} + project`; } }
    else if (s.project === "tighten" && !noLooser(s, p.value, value)) ignored = `${where} sets ${s.name} to ${showValue(s, p.value)}, which was left out: a project file can't ${LOOSER[s.name] ?? "loosen this"}`;
    else { value = p.value; from = "project"; }
  } else if (raw !== undefined) ignored = `${projectFile ?? "the project's clibaton.config.json"} sets ${s.name}, which is yours to choose: it was left out`;
  if (s.env && env?.[s.env] != null && String(env[s.env]).trim() !== "") {
    const p = tryParse(s, s.type === "paths" ? String(env[s.env]).split(delimiter).join("\n") : env[s.env]);
    if (p.ok) { value = s.project === "add" ? [...new Set([...value, ...p.value])] : p.value; from = "environment"; } else problems.push(`${s.env}: ${p.error}`);
  }
  if (flags && flags[s.name] != null) {
    const p = tryParse(s, flags[s.name]);
    if (p.ok) { value = p.value; from = "flag"; } else problems.push(`${s.flag ?? s.name}: ${p.error}`);
  }
  return { name: s.name, value, from, shown: showValue(s, value), setting: s, ...(ignored ? { ignored } : {}), ...(problems.length ? { problems } : {}) };
}

/** One setting's resolved value: the same as its row in resolveSettings. */
export function settingValue(name, { startup = false, flags = {}, env = process.env, project = null, projectFile = null, user, broken = user ? null : settingsBroken(env) } = {}) {
  const s = settingNamed(name);
  if (!s) throw new Error(`no setting named ${name}`);
  return resolveOne(s, { startup, flags, env, project, projectFile, user: user ?? readUserSettings(env), broken });
}

/** The project file's keys, read the way the gateway reads it (JSON or YAML), or null. */
export async function readProjectSettings(cwd) {
  const { findConfigFile, readConfigFile } = await import("./config.js");
  const file = findConfigFile(cwd);
  if (!file) return { project: null, projectFile: null };
  try { return { project: await readConfigFile(file), projectFile: file }; } catch { return { project: null, projectFile: file }; }
}

/**
 * The same, without waiting: for the watcher, which reads it at every wall so that a change applies at
 * once. `yaml` is the YAML module, for a .yaml file.
 */
export function readProjectSettingsSync(cwd, { yaml = null, findConfigFile } = {}) {
  const file = findConfigFile?.(cwd);
  if (!file) return { project: null, projectFile: null };
  try {
    const text = readFileSync(file, "utf8");
    const j = /\.ya?ml$/i.test(file) ? (yaml ? yaml.parse(text) : null) : JSON.parse(text);
    return { project: j && typeof j === "object" ? j : null, projectFile: file };
  } catch { return { project: null, projectFile: file }; }
}

/** Saves one of your own settings. Returns its new value. */
export function setUserSetting(name, raw, env = process.env) {
  const s = settingNamed(name);
  if (!s) throw new Error(`no setting named ${name}; \`cli-baton settings\` lists them`);
  const value = parseValue(s, raw);
  if (s.name === "agents") {
    const gw = { sharedDir: defaultSharedDir(env) }, saved = readModelOrder(gw);
    writeModelOrder(gw, { order: value, skip: (saved?.skip ?? []).filter((x) => !value.includes(x)), opencode: saved?.opencode ?? {} });
    return value;
  }
  { const broken = settingsBroken(env); if (broken) throw new Error(broken); } // it would be overwritten
  const all = readJsonFile(settingsFile(env));
  all[s.name] = value;
  writePrivateFile(settingsFile(env), JSON.stringify(all, null, 2) + "\n");
  return value;
}

/** Takes one of your settings (or all of them) back to the default. Returns the names reset. */
export function resetUserSetting(name, env = process.env) {
  { const broken = settingsBroken(env); if (broken && name) throw new Error(broken); if (broken) renameSync(settingsFile(env), `${settingsFile(env)}.unreadable`); }
  const all = readJsonFile(settingsFile(env));
  const names = name ? [settingNamed(name)?.name ?? (() => { throw new Error(`no setting named ${name}; \`cli-baton settings\` lists them`); })()] : [...Object.keys(all), ...(readUserSettings(env).agents ? ["agents"] : [])];
  if (names.includes("agents")) { const gw = { sharedDir: defaultSharedDir(env) }, saved = readModelOrder(gw); if (saved) writeModelOrder(gw, { order: [], skip: saved.skip, opencode: saved.opencode }); }
  for (const n of names) delete all[n];
  if (existsSync(settingsFile(env)) || Object.keys(all).length) writePrivateFile(settingsFile(env), JSON.stringify(all, null, 2) + "\n");
  return names;
}

/**
 * When takeover is turned on: the hook that stops Claude Code's own restart of work a relay took over
 * (as `watch --install --relay auto` adds it), and whether the watcher starts at login. Returns what to tell.
 */
export async function takeoverReady(env = process.env, self = "cli-baton") {
  const out = [];
  try {
    const w = await import("./wall.js"), command = w.restartHookCommand();
    if (command) { const h = w.installHook({ file: w.settingsPath({ user: true, env }), command, restart: true }); if (h.added) out.push(`Added a hook in ${h.file}: Claude Code no longer restarts work a relay took over.`); }
  } catch (e) { out.push(`Could not add the hook to Claude Code's settings: ${e.message}.`); }
  try { const auto = await import("./autostart.js"); if (!auto.loginItemStatus(auto.loginItem({})).installed) out.push(`The watcher doesn't start at login yet, and takeover needs it: ${self} watch --install`); } catch { /* can't tell */ }
  return out.join(" ");
}

/**
 * When hand-over is turned to ask or auto (D-319): the PostToolUse hook that tells a session to finish its
 * step, in Claude Code's settings and in Codex's hooks file. Returns what to tell.
 */
export async function handOverReady(env = process.env) {
  const out = [];
  const w = await import("./wall.js"), { handOverDir } = await import("./hand-over.js"), dir = handOverDir(defaultSharedDir(env));
  for (const [tool, file, name] of [["claude", w.settingsPath({ user: true, env }), "Claude Code"], ["codex", w.codexHooksPath(env), "Codex"]]) {
    const command = w.handOverHookCommand(tool, dir);
    if (!existsSync(dirname(file))) continue; // that agent isn't used here: no folder is made for it
    if (!command) { out.push(`A temporary npx copy of cli-baton can't add the hand-over hook: install cli-baton to use it.`); break; }
    try {
      const h = w.installHook({ file, command, ...(tool === "codex" ? { commandWindows: `& ${command}`, name: w.HANDOVER_NAME } : {}), handover: true });
      if (h.added) out.push(tool === "codex" ? `Added a hook in ${file}: Codex asks you once to trust it. In Codex, open /hooks, then PostToolUse: it is called "${w.HANDOVER_NAME}".` : `Added a hook in ${file}: Claude Code can now be asked to finish its step before its limit.`);
    } catch (e) { out.push(`Could not add the hand-over hook to ${name}'s settings: ${e.message}.`); }
  }
  if (!settingValue("takeover", { env }).value) out.push("Hand-over needs takeover on too: cli-baton settings set takeover on");
  return out.join(" ");
}

/** When hand-over is turned off: its hook goes, so nothing runs after every tool call any more. */
export async function handOverOff(env = process.env) {
  const w = await import("./wall.js"), out = [];
  for (const file of [w.settingsPath({ user: true, env }), w.codexHooksPath(env)]) {
    try { if (w.uninstallHook({ file, handover: true }).removed) out.push(`Removed the hand-over hook from ${file}.`); } catch (e) { out.push(`Could not remove the hand-over hook from ${file}: ${e.message}.`); }
  }
  return out.join(" ");
}

/** Whether the hand-over hook is in place for `tool`. */
export async function handOverHookReady(tool, env = process.env) {
  const w = await import("./wall.js");
  try { return w.hookStatus({ file: tool === "codex" ? w.codexHooksPath(env) : w.settingsPath({ user: true, env }), handover: true }); } catch { return false; }
}

/** The lines of `cli-baton settings`. */
export function renderSettings(rows, { file, broken = null } = {}) {
  const w = Math.max(...rows.map((r) => r.name.length));
  const out = rows.map((r) => `  ${r.name.padEnd(w)}  ${r.shown}${r.from === "default" ? "" : `   (from ${r.from === "user" ? "your settings" : r.from})`}`);
  const notes = [...(broken ? [broken] : []), ...rows.flatMap((r) => [...(r.ignored ? [r.ignored] : []), ...(r.problems ?? [])])];
  return [
    "Settings (each from a flag, the environment, this project, your settings or the default):",
    ...out,
    ...(notes.length ? ["", ...notes.map((n) => `! ${n}`)] : []),
    "",
    "Change one: cli-baton settings set <name> <value>    Back to the default: cli-baton settings reset <name>",
    "What each means: cli-baton settings get <name>       A few questions instead: cli-baton settings guide",
    ...(file ? [`Your settings file: ${file}`] : [])
  ].join("\n");
}

/** `cli-baton settings get <name>`: the value, where it came from, and what it means. */
export function renderSetting(r) {
  const s = r.setting;
  const takes = s.type === "bool" ? "on or off" : s.type === "choice" ? s.choices.join(", ") : s.type === "percent" ? "1 to 100" : s.type === "count" ? "a number, or none" : s.type === "hours" ? "like 22:00-07:00, or none" : s.choices ? `a list of ${s.choices.join(", ")}` : "a list, separated by commas";
  return [`${s.label} (${s.name}): ${r.shown}`, `  from: ${r.from === "user" ? "your settings" : r.from}${s.env ? `   environment: ${s.env}` : ""}${s.flag ? `   flag: ${s.flag}` : ""}`, `  ${s.help}`, `  takes: ${takes}; default: ${showValue(s, s.default)}`, ...(r.ignored ? [`! ${r.ignored}`] : []), ...(r.problems ?? []).map((p) => `! ${p}`)].join("\n");
}

/** For the dashboard: each setting as data. */
export function settingsData(rows) {
  return rows.map((r) => ({ name: r.name, label: r.setting.label, help: r.setting.help, type: r.setting.type, choices: r.setting.choices ?? null, value: r.value, shown: r.shown, from: r.from, default: showValue(r.setting, r.setting.default), ...(r.ignored ? { ignored: r.ignored } : {}) }));
}

const folded = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const expand = (p, home = homedir()) => (p === "~" ? home : p.startsWith("~/") || p.startsWith("~\\") ? join(home, p.slice(2)) : p);

/**
 * `never-touch` split in two: whole folders cli-baton stays out of (absolute, or ~), and folders inside a
 * project that the agents may not change (as --protect globs). `cwd`: where they work, so that a folder in
 * it given by its whole path is one of those too.
 */
export function neverTouch(list, home = homedir(), cwd = null) {
  const folders = [], inside = [], here = cwd ? realPath(cwd) : null;
  for (const raw of list ?? []) {
    const p = expand(String(raw).trim(), home);
    if (!p) continue;
    if (isAbsolute(p)) {
      const f = realPath(p);
      folders.push(f);
      if (here && folded(f) !== folded(here) && insideNeverTouch(f, [here])) inside.push(`${relative(here, f).replace(/\\/g, "/")}/**`);
    } // one spelling: a link, macOS's /var → /private/var, a short Windows name
    else inside.push(`${p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "")}/**`);
  }
  return { folders, protect: inside };
}

/** The never-touch folder `dir` is in (or is), or null. */
export function insideNeverTouch(dir, folders) {
  const d = folded(realPath(String(dir)));
  return folders.find((f) => { const x = folded(f); return d === x || d.startsWith(x.endsWith(sep) ? x : x + sep); }) ?? null;
}
