# Progress toward 1.0

Resume rule: read [ROADMAP-1.0.md](ROADMAP-1.0.md), this file and [DECISIONS.md](DECISIONS.md),
then continue at "Next". One branch and one pull request per milestone.

| # | Milestone | State |
| --- | --- | --- |
| M1 | Drivers + probes + doctor | **in review** (branch `m1-drivers`) |
| M2 | Session format v1 | not started |
| M3 | MCP server | not started |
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

## Next
Open the M1 pull request and watch CI on 3 OSes. Then M2 (session format v1).
