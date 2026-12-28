#!/usr/bin/env node
// Upgrading an install that already has relays, end to end, as a user would (D-314). For each older
// version: install it with that version's own install script, make relays with it (finished,
// interrupted, paused, and in a folder without git where that version had them), then bring it to this
// commit the way the docs say (`cli-baton upgrade`, and if that older upgrade stops, the install line
// again) and check that nothing was lost, crashed or shown wrongly: status, dashboard, back, resume and
// uninstall.
//   node scripts/upgrade-check.mjs [--from <commit>]...   (POSIX; the stand-in agent answers, no model call)
// Everything happens in a temporary folder: home, app folder, npm prefix, state. Committed work only.
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, spawn } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Installs from the last two weeks: the first with the install script, and the last before relays needed git.
const DEFAULT_FROM = ["dd4807d43340fa913603db20675bcc4d7d8a436d", "7ef4458ed3ca20015d8b6f203dfa92434c041b62"];
const args = process.argv.slice(2);
const froms = args.flatMap((a, i) => (args[i - 1] === "--from" ? [a] : []));
if (process.platform === "win32") { console.log("upgrade-check runs on macOS and Linux (install.sh)."); process.exit(0); }

let failed = 0;
const check = (ok, what, detail = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok || !detail ? "" : `\n${String(detail).trim().slice(-2500)}`}`); if (!ok) failed++; return ok; };
const FAKE = join(ROOT, "packages", "core", "src", "testing", "fake-cli.mjs");
const AGENTS = ["claude", "codex", "gemini", "agy", "opencode", "pi"];
const crashed = (r) => r.status === 70 || /hit a bug it didn't expect/.test(r.out);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

function gitIn(cwd, ...a) {
  const r = spawnSync("git", ["-c", "user.name=check", "-c", "user.email=check@example.invalid", "-c", "init.defaultBranch=main", ...a], { cwd, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

async function oneVersion(from) {
  console.log(`\n── from ${from.slice(0, 7)} to ${gitIn(ROOT, "rev-parse", "--short", "HEAD").out}`);
  if (gitIn(ROOT, "cat-file", "-e", `${from}^{commit}`).status !== 0) gitIn(ROOT, "fetch", "--quiet", "--depth=1", "origin", from);
  if (!check(gitIn(ROOT, "cat-file", "-e", `${from}^{commit}`).status === 0, `commit ${from.slice(0, 7)} is here`)) return;
  const tmp = mkdtempSync(join(tmpdir(), "baton-upgrade-"));
  const home = join(tmp, "home"), app = join(tmp, "app"), prefix = join(tmp, "npm-global"), src = join(tmp, "src");
  for (const d of [home, prefix, src]) mkdirSync(d, { recursive: true });
  const binDir = join(prefix, "bin");
  // Only Node, git and the usual system folders: no real agent and no cli-baton of yours can answer.
  // Node's own folder can hold globally installed agents too, so only node, npm and git are linked in.
  const tools = join(tmp, "tools"); mkdirSync(tools);
  for (const t of ["node", "npm", "npx", "git"]) {
    const at = t === "node" ? process.execPath : spawnSync("sh", ["-c", `command -v ${t}`], { encoding: "utf8" }).stdout.trim();
    if (at) symlinkSync(at, join(tools, t));
  }
  const path = [binDir, tools, "/usr/bin", "/bin"].filter((d) => d === binDir || d === tools || ![...AGENTS, "cli-baton"].some((a) => existsSync(join(d, a))));
  const keep = ["TMPDIR", "LANG", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];
  const env = {
    ...Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".state"), PATH: path.join(delimiter),
    CLI_BATON_HOME: app, CLI_BATON_REPO: src, CLI_BATON_REF: "main", CLI_BATON_NO_SETUP: "1", CLI_BATON_NO_TIP: "1",
    CLIBATON_NO_SYSTEMD: "1", CLIBATON_NO_SERVICE_START: "1", npm_config_prefix: prefix, NPM_CONFIG_PREFIX: prefix,
    CLAUDE_BIN: FAKE, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: join(tmp, "fake")
  };
  const run = (cmd, a, o = {}) => { const r = spawnSync(cmd, a, { env: { ...env, ...(o.env ?? {}) }, cwd: o.cwd ?? home, encoding: "utf8", timeout: o.timeout ?? 600000 }); return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}` }; };
  const baton = (cwd, ...a) => run(join(binDir, "cli-baton"), a, { cwd, timeout: 300000 });
  const scenario = (name, spec) => { const f = join(tmp, `${name}.json`); writeFileSync(f, JSON.stringify(spec)); return { FAKE_CLI_SCENARIO: f, FAKE_CLI_STATE: join(tmp, `fake-${name}`) }; };
  const project = (name, git = true) => {
    const d = join(home, name); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "package.json"), JSON.stringify({ name, scripts: { test: "node -e 0" } }));
    if (git) { gitIn(d, "init", "-q"); gitIn(d, "add", "-A"); gitIn(d, "commit", "-qm", "init"); }
    return d;
  };
  // A relay in a session of its own, so the whole of it, agent included, can be killed like a closed terminal.
  const background = (cwd, extra, a) => spawn(join(binDir, "cli-baton"), a, { cwd, env: { ...env, ...extra }, detached: true, stdio: "ignore" });
  const waitFor = async (fn, ms) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) if (fn()) return true; return fn(); };
  const workStarted = (extra) => { try { return readFileSync(join(extra.FAKE_CLI_STATE, "calls.jsonl"), "utf8").split("\n").filter(Boolean).length >= 1; } catch { return false; } };
  const killAgents = (extra) => { try { for (const l of readFileSync(join(extra.FAKE_CLI_STATE, "calls.jsonl"), "utf8").split("\n").filter(Boolean)) { const pid = JSON.parse(l).pid; if (!(Number.isInteger(pid) && pid > 1)) continue; try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } } } catch { /* none */ } };

  // The source: the old commit as main, as GitHub would serve it.
  gitIn(ROOT, "update-ref", "refs/upgrade-check/old", from);
  gitIn(src, "init", "-q", "--bare");
  gitIn(src, "fetch", "--quiet", ROOT, "+refs/upgrade-check/old:refs/heads/main");
  gitIn(ROOT, "update-ref", "-d", "refs/upgrade-check/old");
  const oldScript = join(tmp, "install-old.sh");
  writeFileSync(oldScript, gitIn(ROOT, "show", `${from}:scripts/install.sh`).out + "\n");
  let r = run("sh", [oldScript]);
  if (!check(r.status === 0 && existsSync(join(binDir, "cli-baton")), "the older version installs with its own install script", r.out)) return;
  const has = (word) => readFileSync(join(app, "packages", "core", "bin", "cli-baton.js"), "utf8").includes(word);

  // Relays made by the older version.
  const done = project("done"), cut = project("cut"), held = project("held"), plain = project("plain", false);
  r = baton(done, "relay", "Add a notes file", "--verify", "npm test", "--max-turns", "1", "--id", "done1");
  check(!crashed(r) && existsSync(join(done, ".clibaton")), "a relay that finishes", r.out);
  const slow = scenario("cut", { claude: { default: { mode: "ok", delayMs: 60000 } } });
  const c = background(cut, slow, ["relay", "Cut task", "--verify", "npm test", "--max-turns", "1", "--id", "cut1"]);
  // Reaped as soon as it dies: a dead child nobody reaped still answers to its pid, and would look alive.
  const cGone = new Promise((ok) => c.once("exit", ok));
  await waitFor(() => workStarted(slow), 60000);
  await sleep(1500);
  try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ }
  // An older version may run the relay in a process of its own: the pid its state names goes too.
  for (const f of [join(cut, ".clibaton", "relays", "cut1.json"), join(cut, ".clibaton", "relay.json")]) {
    try { const pid = JSON.parse(readFileSync(f, "utf8")).pid; if (Number.isInteger(pid) && pid > 1) for (const p of [-pid, pid]) { try { process.kill(p, "SIGKILL"); } catch { /* gone */ } } } catch { /* none */ }
  }
  killAgents(slow); // what the older version leaves running (D-311)
  await Promise.race([cGone, sleep(10000)]);
  check(workStarted(slow), "a relay killed mid-turn");
  const canPause = has('case "pause"');
  if (canPause) {
    const slow2 = scenario("held", { claude: { default: { mode: "ok", delayMs: 60000 } } });
    const h = background(held, slow2, ["relay", "Held task", "--verify", "npm test", "--max-turns", "1", "--id", "held1"]);
    const hGone = new Promise((ok) => h.once("exit", ok));
    await waitFor(() => workStarted(slow2), 60000);
    r = baton(home, "pause");
    const ended = await Promise.race([hGone.then(() => true), sleep(60000).then(() => false)]);
    killAgents(slow2);
    check(r.status === 0 && ended, "a relay stopped by `cli-baton pause`", r.out);
  }
  const hadFolders = has("--verify auto") || existsSync(join(app, "packages", "core", "src", "plain-folder.js"));
  if (hadFolders) {
    r = baton(plain, "relay", "Add hours", "--verify", "auto", "--max-turns", "1");
    check(!crashed(r), "a relay in a folder without git, which this version still had", r.out);
  }
  const before = baton(home, "dashboard", "--once");
  check(!crashed(before), "dashboard --once before the upgrade", before.out);

  // Bring it to this commit as the docs say.
  gitIn(src, "fetch", "--quiet", "--force", ROOT, "HEAD:refs/heads/main");
  const target = gitIn(src, "rev-parse", "main").out;
  r = baton(home, "upgrade");
  if (r.status !== 0) {
    console.log("  (this version's own `cli-baton upgrade` stopped; as TROUBLESHOOTING says, the install line again)");
    r = run("sh", [join(ROOT, "scripts", "install.sh")]);
    check(r.status === 0, "the install line again brings it up to date in place", r.out);
  }
  check(gitIn(app, "rev-parse", "HEAD").out === target, "the app is on this commit", r.out);
  check(gitIn(app, "status", "--porcelain").out === "", "and its folder is clean", gitIn(app, "status", "--short").out);

  // Nothing lost, nothing crashed, nothing shown wrongly.
  r = baton(home, "status");
  check(r.status === 0 && !crashed(r), "status", r.out);
  const after = baton(home, "dashboard", "--once");
  check(after.status === 0 && !crashed(after), "dashboard --once", after.out);
  check(/Add a notes file/.test(after.out), "the finished relay is still listed", after.out);
  check(/interrupted[^\n]*Cut task|Cut task[^\n]*interrupted/.test(after.out), "the killed relay is listed as interrupted", after.out);
  if (canPause) check(/paused[^\n]*Held task|Held task[^\n]*paused/.test(after.out), "the paused relay is listed as paused", after.out);
  r = baton(cut, "back");
  check(!crashed(r), "back in the project of the killed relay", r.out);
  if (canPause) {
    // `resume` lifts the pause and carries on every relay that was stopped or cut off.
    r = baton(home, "resume");
    check(r.status === 0 && !crashed(r) && /cut/.test(r.out) && /held/.test(r.out), "resume lifts the pause and carries on both relays", r.out);
  } else {
    r = baton(cut, "relay", "--resume", "--id", "cut1");
    check(!crashed(r) && !/no relay to resume/.test(r.out), "the killed relay resumes", r.out);
  }
  let now = "";
  if (canPause) {
    await waitFor(() => { now = baton(home, "dashboard", "--once").out; return /running[^\n]*Cut task/.test(now) && /running[^\n]*Held task/.test(now); }, 30000);
    check(/running[^\n]*Cut task/.test(now) && /running[^\n]*Held task/.test(now), "they run again", now);
    // Stopped again with this version's own pause, so nothing is left running when the check ends.
    r = baton(home, "pause");
    await waitFor(() => { now = baton(home, "dashboard", "--once").out; return /^0 running/m.test(now); }, 90000);
    check(r.status === 0 && /^0 running/m.test(now) && !/interrupted[^\n]*Cut task/.test(now), "and `cli-baton pause` stops them, with nothing cut off", now);
  } else {
    now = baton(home, "dashboard", "--once").out;
    check(/Cut task/.test(now) && !/(running|interrupted)[^\n]*Cut task/.test(now), "and it finished", now);
  }
  if (hadFolders) for (const cmd of ["changes", "undo"]) { r = baton(plain, cmd); check(!crashed(r), `\`${cmd}\` in the folder an older relay worked in without git`, r.out); }
  r = baton(home, "report", "--since", "2h");
  check(r.status === 0 && !crashed(r), "report", r.out);
  const stateDir = join(home, ".state", "cli-baton");
  check(!existsSync(join(stateDir, "crash.json")), "no crash was saved", existsSync(join(stateDir, "crash.json")) ? readFileSync(join(stateDir, "crash.json"), "utf8") : "");

  // From here on this commit's own upgrade runs: a newer commit that touches the command's file.
  const work = join(tmp, "work"); gitIn(tmp, "clone", "--quiet", src, work);
  const cmdFile = join(work, "packages", "core", "bin", "cli-baton.js");
  writeFileSync(cmdFile, `${readFileSync(cmdFile, "utf8")}\n// a newer commit\n`);
  gitIn(work, "commit", "--quiet", "-am", "newer"); gitIn(work, "push", "--quiet", "origin", "HEAD:main");
  r = baton(home, "upgrade");
  check(r.status === 0 && gitIn(app, "rev-parse", "HEAD").out === gitIn(work, "rev-parse", "HEAD").out, "the next `cli-baton upgrade` works by itself", r.out);

  r = baton(home, "uninstall", "--yes");
  check(r.status === 0 && !existsSync(app) && !existsSync(join(binDir, "cli-baton")), "uninstall removes the app and the command", r.out);
}

for (const from of froms.length ? froms : DEFAULT_FROM) await oneVersion(from);
console.log(failed ? `\n${failed} check(s) failed` : "\nAll upgrade checks passed.");
process.exitCode = failed ? 1 : 0;

