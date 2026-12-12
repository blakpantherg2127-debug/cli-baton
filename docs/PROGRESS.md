# Progress toward 1.0

Resume rule: read [ROADMAP-1.0.md](ROADMAP-1.0.md), this file and [DECISIONS.md](DECISIONS.md),
then continue at "Next". One branch and one pull request per milestone.

| # | Milestone | State |
| --- | --- | --- |
| M1 | Drivers + probes + doctor | **in review**: PR #1 |
| M2 | Session format v1 | **in review**: PR #2 (stacked on #1) |
| M3 | MCP server | **in review** (branch `m3-mcp-server`, stacked on #2) |
| M4 | ACP + Gemini | not started |
| M5 | Coding handoff | not started |
| M6 | HandoffBench | not started |
| M7 | Quota view + scheduler | partly in M1 (`cli-baton quota`, official snapshots) |
| M8 | Beta kit | not started |
| M9 | 1.0 hardening | not started |

## M1: drivers, probes, doctor

**Built:**
- **Capability probes** (`--version`/`--help`, Codex `app-server generate-json-schema`) and a
  capability record per tool. `cli-baton doctor` prints the drivers and features of each
  installed version.
- **Claude `stream-json` driver:** token streaming via partial messages, TodoWrite plans and the
  official `rate_limit_event` quota windows. The `json` driver is the fallback.
- **Codex:** the `exec --json` default now keeps todo lists, commands and file changes. A new
  app-server JSON-RPC client provides the official `account/rateLimits/read` and an opt-in turn
  driver. Approval requests are declined, and quota-spending methods are blocked.
- **agy `json` driver:** native resume via `--conversation`, native `--json-schema`. Text is the
  fallback.
- **Quota model:** one snapshot shape. `allowed: false` cools the provider until its official
  reset. Includes burn-rate prediction and the `cli-baton quota` command.
- **`FORMAT_CHANGED`:** a new error code, with automatic fallback to the next driver.
- **Robustness:** sanitized, version-pinned fixtures, a drift checker, and a nightly CI job
  against the latest published CLIs.
- **Redaction:** now covers personal sign-in links and OAuth parameters.

**Verified for real** (on Windows, with real CLIs):
- **claude 2.1.319:** a structured call and a streamed call (5 real deltas) through `stream-json`,
  plus official quota windows recorded.
- **codex 0.162.1:** the app-server started, initialized, and returned real rate limits (a 5-hour
  window reported refused until its reset). The process was cleaned up by PID.
  `cli-baton quota` and `cli-baton doctor` were run.
- **agy 1.5.29:** probe and drift check passed. Its JSON error shape was recorded from a real
  call (the account failed the eligibility check).
- **Drift check:** no drift on the installed versions.

**Verified against fakes only:**
- **Codex app-server turns:** the account's 5-hour window was refused during development.
- **agy model answers in JSON mode:** the account wasn't eligible.
- **Legacy fallbacks:** older CLIs aren't installed.
- **Claude TodoWrite:** no agent run yet.

**Tests:** core 158 pass (16 new driver tests). Types pass.

**Real spend for M1:** 4 Claude haiku calls (tiny). Codex: 0 model calls (account reads only).
agy: 1 refused call.

## M2: session format v1

**Built:**
- **Spec and schema:** [docs/spec/session-v1.md](spec/session-v1.md) plus a JSON Schema (draft-07,
  shipped in the package and copied next to the spec).
- **Native storage:** cli-baton writes every session in this format, and 0.1 files are upgraded on read.
- **cli-baton/spec:** validator, export (optionally path-stripped), import, and converters from
  Claude Code logs and Codex rollout files.
- **CLI:** `sessions export | import | validate`.
- **Conformance examples:** 3 valid and 8 invalid.

**Verified for real:**
- **Native resume through a round trip:** a real Claude session (2 turns) was exported (9
  records, valid), imported into a separate state folder, and continued. The next turn resumed
  Claude's own session natively and recalled all facts.
- **Converters on real logs:** one real Codex rollout and one real Claude Code log converted into
  valid sessions, run on the maintainer's machine and checked by counts only.

**Fakes only:** none for M2 (the format is local code; the real round trip covers the gateway path).

**Tests:** core 166 pass (8 new spec tests). Types pass.

**Real spend for M2:** 3 tiny Claude haiku calls.

## M3: MCP server

**Built:**
- **`cli-baton mcp`:** stdio JSON-RPC 2.0 with no new dependencies. Five tools: `baton_run`,
  `baton_handoff`, `baton_sessions`, `baton_status`, `baton_quota`.
- **Protocol:** version negotiation, cancellation, errors returned as tool results with a code and
  a hint.
- **Read-only by default:** agent mode only with `--allow-agent`.
- **Setup docs:** [MCP.md](MCP.md) for Claude Code, Codex and Gemini CLI.
- **CI:** an official MCP Inspector step.

**Verified for real:**
- **Official MCP Inspector 2.18.0:** `tools/list` returned five tools. `baton_status` and
  `baton_quota` returned live states, including Codex's refused 5-hour window read live.
- **Claude Code 2.1.319:** loaded through a per-run `--mcp-config` (no global config changed). It
  connected and called `baton_status`, then a nested `baton_run` to `@claude-haiku` answered "42".
  The final reply reported the Codex cooldown with its official reset time.

**Not verified yet:**
- **Codex as an MCP host:** its 5-hour window was refused until 10:18 UTC.
- **Gemini CLI:** not installed.

**Tests:** core 172 pass (6 new MCP tests, including a spawned real `cli-baton mcp` process).

**Real spend for M3:** 1 outer + 1 nested tiny Claude haiku call.

## Next
Open the M3 pull request (stacked on #2). Verify Codex as an MCP host when its window reopens.
Then M5 (coding handoff) and M4 (ACP + Gemini, which needs Gemini installed and agy eligible).
