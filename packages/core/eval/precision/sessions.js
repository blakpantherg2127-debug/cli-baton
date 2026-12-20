// Handoff precision fixtures (D-162): long synthetic sessions in the shapes Claude Code and Codex
// write, every sentence labelled before the extractor was changed. R = a real decision, fact or
// constraint the next agent needs; N = noise that must not show up under Decisions or Facts
// (narration, status lines, table rows, the user's requests repeated as facts, quoted lists from
// a compaction summary, filler); S = a fact the session later changed, so listing it would be
// stale (it counts as noise, and isn't wanted). Modelled on what real long sessions showed; no real log is here.
//
// A turn is a list of [label, text]. Text that starts with "|", "- " or "#" is its own line; other
// text joins the paragraph before it.

const R = (t) => ["R", t], N = (t) => ["N", t], S = (t) => ["S", t];

/** Status turns an agent writes while it waits on CI: long sessions are full of them. */
function waiting(n, what) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push(["assistant", [N(`Checking ${what} again.`), N(`Run ${i}: ${300 + i * 7} passed, ${i % 3} failed, Windows still running.`), N(`Still waiting on the Windows job for #${118 + (i % 4)}.`)]]);
    if (i % 3 === 0) out.push(["user", [N("Status?")]]);
  }
  return out;
}

/** A markdown table an agent posts as a status report. Every row is noise in a handoff. */
const table = (rows) => [N("| PR | What | CI |"), N("| --- | --- | --- |"), ...rows.map((r) => N(`| ${r.join(" | ")} |`))];

export const SESSIONS = [
  {
    id: "claude-release-train",
    tool: "claude",
    turns: [
      ["user", [R("We're shipping cli-baton 0.3.0 this week."), R("Never force-push main."), R("Every PR must squash-merge with a message that has no attribution lines."), N("Can you get the seven open PRs green and merged?")]],
      ["assistant", [N("I'll start by reading the open PRs."), N("Let me check CI on each one.")]],
      ["assistant", [N("Here's where they stand:"), ...table([["#119", "worktree removal on junctions", "7 pass, Windows running"], ["#120", "long paths on Windows", "9 pass"], ["#121", "split arguments", "8 pass, 1 fail"], ["#122", "full access default", "9 pass"]]), N("All seven PRs are waiting on CI.")]],
      ["user", [R("Merge order is #119 first, then #120, because #120 builds on the junction fix."), N("Go ahead and merge them when they're green.")]],
      ["assistant", [N("Instead I'll prove it in CI."), R("The release branch is release/0.3 and it is cut from main at 94d2bb9."), R("We decided to keep the 0.2 config format readable for one more release.")]],
      ...waiting(9, "#121"),
      ["assistant", [R("The #121 failure is a real bug: PowerShell 5.1 drops quotes inside single-quoted arguments."), N("Looking into the fix now."), R("The fix is to refuse the relay before it starts and print how to quote the command.")]],
      ["user", [R("Don't touch the Windows CI matrix; it stays on Node 22 and 24."), N("Fix #121 and push.")]],
      ["assistant", [N("Pushed the fix to #121."), N("Now waiting on CI again."), ...table([["#121", "split arguments", "9 pass"], ["#123", "worktree race", "running"]])]],
      ...waiting(6, "#123"),
      ["assistant", [R("The npm package is published from packages/core, not from the repo root."), N("Next I'll merge #119 and #120."), N("Done with the merges for now.")]],
      ["user", [R("Hold #123 until Rowan has tried it on his PC."), N("Thanks, keep going with the rest.")]],
      ["assistant", [N("Understood, holding #123."), R("The changelog entry for 0.3.0 goes under the cli-baton heading in CHANGELOG.md."), N("I'm going to update the changelog next.")]]
    ]
  },
  {
    id: "codex-orders-migration",
    tool: "codex",
    turns: [
      ["user", [R("Migrate the orders database to Postgres 17 with less than 5 minutes of downtime."), S("The cutover deadline is March 3."), N("Please plan it and start with the schema diff.")]],
      ["assistant", [N("Reading the current schema."), R("The orders table has 42 million rows and the largest index is 18 GB."), R("We will use logical replication instead of pg_dump, so the cutover only waits for the last catch-up.")]],
      ["assistant", [N("Running the schema diff now."), N("Output below:"), N("| table | status |"), N("| --- | --- |"), N("| orders | 3 columns differ |"), N("| order_items | same |"), R("The order_items table needs no change."), R("Three columns of orders change type: total_cents, placed_at and status.")]],
      ["user", [R("Priya owns the rollback runbook, so send her the plan before the cutover."), N("Can you write the migration script now?")]],
      ["assistant", [N("Writing the migration script."), R("The migration script lives in migrations/007_orders.sql."), N("Then I'll test it against the staging copy.")]],
      ...waiting(8, "the staging replication"),
      ["assistant", [R("Replication lag on staging settled at 2 seconds under the nightly load."), N("That looks good."), N("Next step: the dry-run cutover.")]],
      ["user", [R("Actually, the deadline moved to March 10 because finance closes the quarter first."), N("Keep going.")]],
      ["assistant", [N("Noted, March 10."), N("Starting the dry run."), R("The dry run cut over in 3 minutes 40 seconds, inside the 5 minute limit.")]],
      ["assistant", [N("Writing up the plan for Priya next."), N("Should I also add monitoring alerts?")]],
      ["user", [R("Yes, alert in #orders-oncall when lag passes 30 seconds."), N("And open the PR when it's ready.")]],
      ["assistant", [N("Adding the alert."), R("The lag alert is defined in ops/alerts/replication.yaml."), N("Opening the PR now.")]]
    ]
  },
  {
    id: "claude-compacted-exporter",
    tool: "claude",
    compacted: true,
    summary: [
      ["N", "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation."],
      ["N", "Summary:"],
      ["N", "1. Primary Request and Intent"],
      ["N", "   The user asked to add CSV export to the reports page, and later asked that exports stream so large reports don't run out of memory."],
      ["N", "2. Key Technical Concepts"],
      ["N", "   - Node streams instead of buffering the whole file"],
      ["N", "   - fast-csv for streaming rows"],
      ["N", "3. Files and Code Sections"],
      ["N", "   - src/export.js: the new streaming exporter"],
      ["N", "4. Errors and fixes"],
      ["N", "   - A memory blowup on 2M rows: fixed by using pipeline() instead of concat."],
      ["N", "5. Problem Solving"],
      ["R", "   Decided to keep the old /export.json endpoint for one release."],
      ["N", "   The user said, verbatim:"],
      ["N", '   - "Decided: just make it stream, the big ones crash"'],
      ["N", '   - "Merge both"'],
      ["N", "6. All user messages"],
      ["N", '   - "Add CSV export to the reports page"'],
      ["N", '   - "Make it stream, the big ones crash"'],
      ["N", "7. Pending Tasks"],
      ["N", "   - Add a progress bar to the export button"],
      ["N", "8. Current Work"],
      ["N", "   Wiring the stream into the endpoint; the tests pass."],
      ["N", "9. Optional Next Step"],
      ["N", "   Wire the progress bar into ExportButton.tsx."]
    ],
    turns: [
      ["user", [N("Continue with the progress bar."), R("The progress bar must update at most every 250 ms so the page stays responsive.")]],
      ["assistant", [N("Picking up where we left off."), N("Reading ExportButton.tsx."), R("The export endpoint now sends a Content-Length of -1, so the client can't know the total size.")]],
      ["assistant", [R("We decided to send an X-Total-Rows header so the progress bar can show a percentage."), N("Adding the header now.")]],
      ...waiting(7, "the export tests"),
      ["user", [N("Make it stream, the big ones crash."), R("Exports over 100,000 rows must go through the stream; smaller ones can stay in memory.")]],
      ["assistant", [N("You want exports over 100,000 rows to stream."), N("Implementing that threshold."), R("The threshold lives in src/export.js as STREAM_THRESHOLD = 100000.")]],
      ["assistant", [N("Here's the test run:"), ...table([["unit", "export", "41 passed"], ["e2e", "reports page", "12 passed, 1 skipped"]]), N("All green.")]],
      ["user", [R("Keep the skipped e2e test skipped; it needs the staging bucket."), N("Open the PR.")]],
      ["assistant", [N("Opening the PR now."), R("The PR is #88 and its branch is feat/export-progress.")]]
    ]
  },
  {
    id: "codex-scheduling-api",
    tool: "codex",
    turns: [
      ["user", [R("Design the public REST API for the scheduling service under /api/v3."), R("Clients authenticate with OAuth 2.1 client credentials, never with API keys in the query string."), N("Write the OpenAPI spec first.")]],
      ["assistant", [N("Reading the existing v2 routes."), R("The v2 API has 34 routes and 9 of them are only used by the admin panel."), R("We'll drop the 9 admin-only routes from v3 because the admin panel moves to GraphQL.")]],
      ["assistant", [R("Pagination will be cursor-based instead of offset, because offset scans got slow past page 200 in the logs."), N("Writing the spec now."), R("The spec lives in api/openapi.yaml and is validated by npm run lint:api in CI, which also checks that every route has an example, every error uses the problem details format from RFC 9457, every response lists its rate limit headers, and no route returns a field that the v2 clients documented as removed in the migration guide for the scheduling service.")]],
      ...waiting(6, "the lint:api job"),
      ["user", [N("Can you also handle rate limits?"), R("The default rate limit is 600 requests per minute per client.")]],
      ["assistant", [N("I'll add the rate limit headers."), N("Implementing RateLimit-Policy now."), R("Rate limit headers follow the IETF RateLimit draft: RateLimit-Policy and RateLimit.")]],
      ["assistant", [N("All 34 routes are now described."), N("Waiting on CI."), N("| route group | routes |"), N("| --- | --- |"), N("| bookings | 11 |"), N("| calendars | 8 |")]],
      ["user", [R("Resource ids are ULIDs, so don't expose the database integer ids anywhere."), N("Finish the spec.")]],
      ["assistant", [N("Finishing the spec."), R("Deprecated v2 endpoints stay up for 12 months after v3 launches.")]],
      ["assistant", [R("We decided to version the webhook payloads separately from the REST API, with their own schema_version field starting at 1, because partners told us in the beta that they upgrade their webhook receivers on a different schedule from their API clients and a single version number would force them to deploy both at once whenever only one side changed.")]],
      ...waiting(5, "the spec PR")
    ]
  },
  {
    id: "claude-flaky-queue",
    tool: "claude",
    turns: [
      ["user", [R("The queue tests fail about one run in ten on CI, and only on macOS."), N("Find out why and fix it."), R("Don't add retries to the tests; fix the cause.")]],
      ["assistant", [N("Let me reproduce it locally."), N("Running the queue tests in a loop.")]],
      ...waiting(10, "the loop"),
      ["assistant", [R("The failure is a race: the worker reads queue.json before the writer has renamed the temp file."), R("macOS shows it more because its rename is slower on APFS under load."), N("Instead I'll prove it in CI.")]],
      ["assistant", [N("Here are the loop results:"), ...table([["local linux", "200 runs", "0 failures"], ["local macOS", "200 runs", "19 failures"], ["CI macOS", "50 runs", "6 failures"]]), N("That matches the CI rate.")]],
      ["user", [N("So what's the fix?"), R("Use the same lock file the CLI already uses, src/lock.js, instead of a new mechanism.")]],
      ["assistant", [N("Switching the worker to src/lock.js now."), R("The worker now takes the lock in src/queue/worker.js before reading queue.json."), N("Running the loop again.")]],
      ...waiting(6, "the macOS loop"),
      ["assistant", [R("After the fix, 400 macOS runs had 0 failures."), N("Done."), N("Want me to open the PR?")]],
      ["user", [N("Yes, open it."), R("Mention in the PR that the 1-in-10 rate was measured over 50 CI runs.")]],
      ["assistant", [N("Opening the PR."), R("The PR is #204 on branch fix/queue-race.")]]
    ]
  },
  {
    id: "codex-ci-cache",
    tool: "codex",
    turns: [
      ["user", [R("CI takes 38 minutes on Windows and we want it under 20."), N("Look at the workflow and speed it up."), R("Keep the Node 22 and Node 24 jobs; we support both.")]],
      ["assistant", [N("Reading .github/workflows/ci.yml."), R("The Windows job spends 14 minutes in npm ci because the cache key includes the OS image version, which changes weekly."), R("We'll key the npm cache on package-lock.json only, so a new runner image doesn't throw the cache away.")]],
      ["assistant", [N("Making the change."), N("You asked me to speed up the workflow."), N("Pushing a branch to measure it.")]],
      ...waiting(8, "the measurement run"),
      ["assistant", [R("With the new cache key the Windows job took 23 minutes, down from 38."), N("Still above 20.")]],
      ["user", [R("Split the slow e2e tests into their own job that only runs on pull requests to main."), N("Try that.")]],
      ["assistant", [N("Splitting the e2e tests out."), R("The e2e tests now run in a job named e2e, defined in .github/workflows/e2e.yml."), N("Measuring again.")]],
      ...waiting(5, "the second measurement"),
      ["assistant", [R("The Windows unit job now takes 17 minutes."), N("| job | before | after |"), N("| --- | --- | --- |"), N("| windows / node 22 | 38 min | 17 min |"), N("| e2e | n/a | 9 min |"), N("That meets the target.")]],
      ["user", [N("Great, open the PR."), R("The e2e job must stay required for merging to main.")]],
      ["assistant", [N("Opening the PR."), R("Branch protection on main lists e2e as a required check.")]]
    ]
  }
];

// ------------------------------------------------------------------------- vendor log shapes

const pad = (n) => String(n).padStart(2, "0");
const at = (i) => `2026-12-10T${pad(8 + Math.floor(i / 60))}:${pad(i % 60)}:00.000Z`;

/** The turn's text, and every sentence in it with its label. */
export function turnText(parts) {
  let text = "";
  for (const [, t] of parts) {
    const own = /^(?:\||- |#)/.test(t);
    text += text ? (own || /\n$/.test(text) ? `\n${t}` : ` ${t}`) : t;
    if (own) text += "\n";
  }
  return text.replace(/\n+$/, "");
}

/** A Claude Code log, as Claude Code writes it: compact JSON lines, tool calls and results between turns. */
export function claudeLog(s) {
  const lines = [];
  const base = { parentUuid: null, isSidechain: false, userType: "external", cwd: "/work/project", sessionId: `sess-${s.id}`, version: "2.1.40", gitBranch: "main" };
  let i = 0;
  const push = (o) => { lines.push(JSON.stringify({ ...base, ...o, uuid: `u-${s.id}-${i}`, timestamp: at(i) })); i++; };
  if (s.summary) push({ type: "user", isCompactSummary: true, message: { role: "user", content: s.summary.map(([, t]) => t).join("\n") } });
  for (const [role, parts] of s.turns) {
    if (role === "user") push({ type: "user", message: { role: "user", content: turnText(parts) } });
    else {
      push({ type: "assistant", message: { model: "claude-sonnet-4-5", role: "assistant", content: [{ type: "text", text: turnText(parts) }, { type: "tool_use", id: `t${i}`, name: "Bash", input: { command: "npm test" } }] } });
      push({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${i - 1}`, content: "ok 1 - a\n# pass 1" }] }, toolUseResult: { stdout: "ok 1 - a\n# pass 1" } });
    }
  }
  return lines.join("\n") + "\n";
}

/** A Codex rollout, as Codex writes it: session_meta, messages, tool calls, reasoning and token counts. */
export function codexLog(s) {
  const lines = [];
  let i = 0;
  const push = (type, payload) => { lines.push(JSON.stringify({ timestamp: at(i), type, payload })); i++; };
  push("session_meta", { id: `thread-${s.id}`, timestamp: at(0), cwd: "/work/project", git: { branch: "main", commit_hash: "abc1234" } });
  for (const [role, parts] of s.turns) {
    if (role === "user") push("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: turnText(parts) }] });
    else {
      push("response_item", { type: "reasoning", summary: [{ type: "summary_text", text: "Thinking about the next step" }] });
      push("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: turnText(parts) }] });
      push("response_item", { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", "npm test"] }), call_id: `c${i}` });
      push("response_item", { type: "function_call_output", call_id: `c${i - 1}`, output: "ok" });
      push("event_msg", { type: "token_count", info: null, rate_limits: { primary: { used_percent: 10 + (i % 50), resets_at: 1767000000 } } });
    }
  }
  return lines.join("\n") + "\n";
}
