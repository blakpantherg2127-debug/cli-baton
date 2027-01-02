// D-389: Copy a report for the apps, built by the engine: the same checks as the Windows app's step "Copy a report
// keeps names, folders, projects, prompts and keys out", on the same made-up log and on every line watch and the
// dashboard can print, with made-up files, projects, branches and goals in them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, copyFileSync, appendFileSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir, userInfo, hostname } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { appReport, clean, loadMessages, rules } from "../src/app-report.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "app-report-")));
const lines = join(tmp, "report-lines.txt");
execFileSync(process.execPath, [join(ROOT, "windows", "report-lines.mjs"), lines], { stdio: "ignore" });
const env = { CLI_BATON_REPORT_TEST_NAMES: "MIRA-DESKTOP|Mira \u00d8stby|Mira" };

test("the made-up log keeps what happened, and no name, folder, project, prompt or key", () => {
  const log = join(tmp, "app.log");
  copyFileSync(join(ROOT, "windows", "test", "made-up-log.txt"), log);
  appendFileSync(log, `2026-12-29T10:00:11 watch! signed in as ${userInfo().username} on ${hostname()}\n`);
  const r = appReport({ head: ["cli-baton 0.2.1, the Mac app", "macOS 26.7.3 (build 25G342)"], log, lines, env });
  const secrets = ["Mira", "stby", "MIRA-DESKTOP", userInfo().username.length >= 3 ? userInfo().username : null, hostname().length >= 3 ? hostname() : null,
    "secret-launch-project", "Globex", "acme-web", "delivery date", "plans.md", "notes.txt", "fileserver", "Zm9vYmFy", "cbt_EXAMPLE", "sk-ant-EXAMPLE",
    "mira.ostby", "example.com", "ghp_EXAMPLE", "Clients", "work here", "AppData", "launch-plan", "q3-numbers", "globex-env", "budget"].filter(Boolean);
  assert.deepEqual(secrets.filter((s) => r.includes(s)), [], r);
  assert.match(r, /^cli-baton \d+\.\d+\.\d+, the Mac app\nmacOS /);
  for (const kept of ["dashboard started again", "hit its limit", "uncommitted changes the Codex session"]) assert.ok(r.includes(kept), `what happened is kept: ${kept}\n${r}`);
});

test("every line watch and the dashboard can print keeps no made-up file, project, branch or goal", () => {
  const every = join(tmp, "every.txt");
  execFileSync(process.execPath, [join(ROOT, "windows", "report-lines.mjs"), "--made-up", every], { stdio: "ignore" });
  // As C#'s File.ReadAllLines reads them, which the Windows step does: a lone \r ends a line too.
  const text = readFileSync(every, "utf8").split(/\r\n|\r|\n/), secrets = readFileSync(every + ".secrets", "utf8").split(/\r\n|\r|\n/);
  const messages = loadMessages(lines);
  const left = text.map((l, i) => [clean(l, messages, []), secrets[i]]).filter(([c, s]) => s && c.includes(s)).map(([c]) => c);
  assert.ok(text.length > 1000, `${text.length} lines`);
  assert.deepEqual(left.slice(0, 20), [], `${left.length} of ${text.length} lines keep a made-up name`);
});

test("a Mac's folders, names in any alphabet, and a Mac app's own files (D-389)", () => {
  assert.equal(rules("open /Users/zo\u00eb/Projects/shop and /Volumes/Work/plans"), "open [a folder]");
  assert.equal(rules("Error in \u00c9quipe-\u00c9t\u00e9.md", []), "Error in [a file]");
  assert.equal(rules("signed in as Zo\u00eb Ann", ["Zo\u00eb Ann"]), "signed in as [a name]");
  assert.equal(rules("cli-baton.app and app.log"), "cli-baton.app and app.log");
});
