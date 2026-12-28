// `cli-baton beta-check` (D-202): is this machine ready for the beta, and what will a tester see?
// Runs, with no model call, what docs/BETA.md asks a tester to try: git, `doctor` on this machine,
// then, in a temp home and a temp git project with the fake Claude Code (src/testing/fake-cli.mjs),
// `continue --show` on a session that stopped, a one-turn relay, the dashboard served and fetched once,
// and `report`. One line per step, ✓ or ✗ with the fix. Nothing on this machine is changed.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const FAKE_AGENT = fileURLToPath(new URL("./testing/fake-cli.mjs", import.meta.url));

/** Runs `node <cli> <args>`; resolves with { status, out }, or "matched" once `until` matches the output. */
function runCli({ node, cli, args, cwd, env, until, ms = 120000 }) {
  return new Promise((done) => {
    let out = "", ended = false, child;
    const end = (status) => { if (ended) return; ended = true; clearTimeout(timer); try { child?.kill(); } catch { /* gone */ } done({ status, out }); };
    const timer = setTimeout(() => end("timeout"), ms);
    try { child = spawn(node, [cli, ...args], { cwd, env, windowsHide: true }); } catch (e) { out = e.message; end(null); return; }
    const on = (d) => { out += d; if (until && until.test(out)) end("matched"); };
    child.stdout.on("data", on);
    child.stderr.on("data", on);
    child.on("error", (e) => { out += e.message; end(null); });
    child.on("close", (code) => end(code));
  });
}

/**
 * Runs the steps and prints one line each through `log`.
 * @param {{cli: string, node?: string, env?: object, log?: (s: string) => void, keep?: boolean}} o
 * @returns {Promise<{ok: boolean, steps: {name: string, ok: boolean, fix?: string}[]}>}
 */
export async function betaCheck({ cli, node = process.execPath, env = process.env, log = console.log, keep = false } = {}) {
  const steps = [];
  const step = (name, ok, fix, detail) => {
    steps.push({ name, ok, ...(ok ? {} : { fix }) });
    log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `\n    fix: ${fix}${detail ? `\n    ${String(detail).trim().split("\n").slice(-3).join("\n    ")}` : ""}`}`);
    return ok;
  };
  const root = mkdtempSync(join(tmpdir(), "cli-baton-beta-check-"));
  const home = join(root, "home"), proj = join(root, "project");
  mkdirSync(home); mkdirSync(proj);
  try {
    // 1. git, which every relay needs.
    const g = spawnSync("git", ["--version"], { env, encoding: "utf8" });
    const hasGit = step("git is installed", g.status === 0, "install git (https://git-scm.com), then open a new terminal", g.error?.message);

    // 2. doctor, on this machine as it is: Node, and the agents found. No model call.
    const d = await runCli({ node, cli, args: ["doctor"], cwd: root, env, ms: 60000 });
    const agent = /^✓ (claude|codex|agy|gemini-cli)\b/m.test(d.out);
    // Missing git, said above, is no second problem: anything else doctor marks with ✗ is.
    const onlyGit = !hasGit && !d.out.split(/\r?\n/).some((l) => /^✗/.test(l) && !/^✗ git isn't installed/.test(l));
    step("doctor: Node and at least one coding agent", (d.status === 0 || onlyGit) && agent, agent ? "run `cli-baton doctor` and follow what it says" : "install a coding agent and sign in to it; `cli-baton doctor` gives the command for each", d.out);

    // The rest runs sealed: a temp home and state, and the fake Claude Code as the only agent it uses.
    const sealed = { ...env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, "state"), LOCALAPPDATA: join(home, "local"), CLI_BATON_STATE_DIR: join(home, "cli-baton"), CLAUDE_BIN: FAKE_AGENT, FAKE_CLI_KIND: "claude", FAKE_CLI_STATE: join(root, "fake"), CLI_BATON_NO_TIP: "1" };
    for (const k of ["CODEX_BIN", "AGY_BIN", "GEMINI_CLI_BIN", "OPENCODE_BIN", "PI_BIN"]) delete sealed[k];
    let made = false;
    if (hasGit) {
      const git = (...a) => spawnSync("git", a, { cwd: proj, env: sealed, encoding: "utf8" });
      writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "beta-check", private: true, scripts: { test: "node test.js" } }));
      writeFileSync(join(proj, "test.js"), "console.log('not ok 1 - the json flag'); console.log('# pass 0'); console.log('# fail 1'); process.exit(1);\n");
      made = git("init", "-q").status === 0 && git("add", "-A").status === 0 && git("-c", "user.name=beta", "-c", "user.email=beta@example.invalid", "commit", "-qm", "start").status === 0;
      if (made) {
        // A Claude Code session in this project that stopped partway.
        // The folder as cli-baton will see it (process.cwd()): on macOS that's the real path under
        // /private, and on Windows it can be the short 8.3 form of the temp folder.
        const top = spawnSync(node, ["-e", "process.stdout.write(process.cwd())"], { cwd: proj, encoding: "utf8" }).stdout || proj;
        const logDir = join(home, ".claude", "projects", top.replace(/[^A-Za-z0-9]/g, "-"));
        mkdirSync(logDir, { recursive: true });
        const t = Date.now() - 60000;
        writeFileSync(join(logDir, "beta0000-0000-4000-8000-000000000000.jsonl"), [
          { type: "user", sessionId: "beta", cwd: top, timestamp: new Date(t).toISOString(), message: { role: "user", content: "Add a --json flag to the report command." } },
          { type: "assistant", sessionId: "beta", cwd: top, timestamp: new Date(t + 5000).toISOString(), message: { role: "assistant", model: "claude-sonnet", content: [{ type: "text", text: "Added the flag; the tests are still to write." }] } }
        ].map((r) => JSON.stringify(r)).join("\n") + "\n");
      }
    }
    const noProject = "the steps below need git and a temp git project; fix git first";

    // 3. continue --show: the handoff, and no model call.
    const c = made ? await runCli({ node, cli, args: ["continue", "--show"], cwd: proj, env: sealed, ms: 60000 }) : { status: null, out: noProject };
    step("continue --show: a handoff from a session that stopped", c.status === 0 && /## Session handoff/.test(c.out), made ? "run `cli-baton continue --show` in a project where Claude Code stopped, and send the output with a bug report" : noProject, c.out);

    // 4. A one-turn relay with the fake agent: a worktree, a turn, the tests, a checkpoint.
    const r = made ? await runCli({ node, cli, args: ["relay", "Add a --json flag to the report command", "--verify", "node test.js", "--on", "claude", "--max-turns", "1", "--setup", "none", "--brief", "off", "--no-verify-requirements"], cwd: proj, env: sealed }) : { status: null, out: noProject };
    step("relay: a worktree, a turn and the tests", r.status === 1 && /started in its own worktree/.test(r.out) && /turn 1 on claude/.test(r.out), made ? "run `cli-baton doctor`; if it looks right, send this output with a bug report" : noProject, r.out);

    // 5. The dashboard, served on this machine and fetched once, then stopped.
    const dash = await new Promise((done) => {
      let out = "", child;
      const end = (page) => { clearTimeout(timer); try { child?.kill(); } catch { /* gone */ } done({ out, page }); };
      const timer = setTimeout(() => end(""), 30000);
      try { child = spawn(node, [cli, "dashboard", "--port", "0"], { cwd: proj, env: sealed, windowsHide: true }); } catch (e) { out = e.message; end(""); return; }
      let asked = false;
      const on = (x) => {
        out += x;
        const m = out.match(/(http:\/\/127\.0\.0\.1:\d+)\/#token=\S+/);
        if (m && !asked) { asked = true; fetch(`${m[1]}/`).then((res) => res.text()).then(end, () => end("")); }
      };
      child.stdout.on("data", on);
      child.stderr.on("data", (x) => (out += x));
      child.on("error", (e) => { out += e.message; end(""); });
    });
    step("dashboard: served on this machine and opened", /<title>cli-baton<\/title>/.test(dash.page), "check that nothing blocks 127.0.0.1 (a firewall or a proxy), then run `cli-baton dashboard`", dash.out);

    // 6. report: what happened, from the relay above.
    const rep = await runCli({ node, cli, args: ["report", "--since", "1h"], cwd: proj, env: sealed, ms: 60000 });
    step("report: what happened while you were away", rep.status === 0 && (made ? /1 relay started/.test(rep.out) : /relays? started|Nothing happened/.test(rep.out)), "run `cli-baton report` and send the output with a bug report", rep.out);
  } finally {
    if (!keep) { try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
  const ok = steps.every((s) => s.ok);
  log(ok ? "\nReady for the beta: every step worked, with no model call." : `\n${steps.filter((s) => !s.ok).length === 1 ? "1 step needs" : `${steps.filter((s) => !s.ok).length} steps need`} a fix (above).`);
  return { ok, steps };
}
