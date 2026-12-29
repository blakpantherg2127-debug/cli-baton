# cli-baton 1.0 roadmap

Status: **approved** (2026-12-11). Progress is tracked in [PROGRESS.md](PROGRESS.md).

**Goal:** cli-baton becomes the session layer for AI agents, so a long task survives any single
model, account or tool. 0.1 proved the idea: failover, quota parsing, handoffs (93.1% fact
retention live), on scraped CLI output. 1.0 moves it onto each vendor's official structured
interface and adds what makes it the default for long and multi-agent work:
- an MCP server, so agents can call it;
- coding handoffs that carry workspace state;
- an open session format;
- a real benchmark;
- a quota view.

---

## 1. What the installed CLIs offer (probed 2026-12-10)

| Tool | Version | Structured interface found | Notes |
| --- | --- | --- | --- |
| Claude Code | 2.1.319 | `-p --input-format stream-json --output-format stream-json` (NDJSON both ways). Message types seen in a real call: `system/init`, `system/api_retry`, `assistant`, **`rate_limit_event`**, `system/post_turn_summary`, `result` | `rate_limit_event.rate_limit_info` gives **official utilization and `resetsAt` for each window** (`five_hour`, `seven_day`). |
| Claude Agent SDK | npm 0.3.337 | Wraps the same stream-json protocol | A heavy dependency with frequent releases. Use it optionally, not as a hard dependency (see D-28). |
| Codex | 0.162.1 | `codex exec --json` (JSONL events; already used). **`codex app-server`** (JSON-RPC over stdio, marked *experimental*), which can **generate its own JSON Schema and TS bindings** | The app-server protocol has `thread/*` (start, resume, fork, compact, list), **`account/rateLimits/read`**, `account/rateLimits/updated` and **`account/usage/read`**. It also has `account/rateLimitResetCredit/consume`, which spends credits; cli-baton will **never** call it. |
| Codex SDK | npm 0.175.0 | Wraps `codex exec --json` | Newer than the installed CLI (0.162), so version detection is needed. |
| agy (Antigravity) | 1.5.27 | `-p --output-format json / stream-json`, `--input-format stream-json`, **`--json-schema`**, **`agy acp`** (an ACP stdio server), and `conversation_id` in the output (usable for native resume) | Accounts that fail its eligibility check get an error with a **personal sign-in link**, so redaction covers those links (see §8). |
| Gemini CLI | not installed (npm 0.73.0) | Headless `--output-format json`; ACP mode | Install and sign in to use it (`npm i -g @google/gemini-cli`, then `gemini`). |
| MCP | SDK 1.32.2, Inspector 2.18.0 | stdio transport | |
| ACP | `@agentclientprotocol/sdk` 2.13.2 | stdio JSON-RPC | agy and Gemini support it natively. Claude Code and Codex reach it through Zed's adapters. |

**Stability ranking** (what we can lean on): Claude stream-json and `codex exec --json` are
documented and widely used, so they're the primary interfaces. Codex app-server is official but
labelled experimental: use it, pin its generated schema per version, and fall back to
`exec --json`. agy JSON output is new; ACP is versioned and multi-vendor. Plain-text parsing
remains only as a last-resort fallback.

## 2. Architecture changes

```
            ┌──────────────── cli-baton core (unchanged API: run / stream / sessions / status) ────────────────┐
 MCP host ─▶│ mcp server ─┐                                                                                     │
 (Claude    │             ▼                                                                                     │
 Code, Codex│  Gateway ─▶ Router ─▶ Driver (per adapter, chosen by capability probe of the installed version)  │
 Gemini CLI)│     │                   ├─ claude:   stream-json  │ Agent SDK (if installed) │ text fallback        │
            │     │                   ├─ codex:    app-server (pinned schema) │ exec --json │ text fallback       │
            │     │                   ├─ agy:      stream-json │ acp │ text fallback                             │
            │     │                   ├─ gemini:   headless json │ acp                                          │
            │     │                   └─ acp:      any ACP agent (generic)                                       │
            │     ▼                                                                                               │
            │  Session store (session-v1 format) ◀─ workspace recorder (git, tests, plan, commands)                │
            │  Quota service ◀─ rate_limit_event · account/rateLimits · headers · wall history ─▶ scheduler         │
            └───────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Adapters split into drivers.** An adapter declares several drivers, ordered by preference.
  `probe()` checks the installed version (`--version`, `--help` features, `app-server
  generate-json-schema`) and caches a **capability record**: driver, protocol version, native
  resume, structured output, streaming, quota signal, ACP. `doctor` prints that record for each
  tool and version.
- **Version-pinned fixtures.** Recorded protocol transcripts (redacted) for each CLI version live
  in `fixtures/<tool>/<version>/`. Drivers are tested against every pinned version, and a
  **nightly CI job** installs the latest CLIs (no login), probes them, and fails loudly with a
  `FORMAT_CHANGED` code and a hint if the schema, help output or event shapes drift.
- **Long-lived processes.** app-server and ACP are persistent JSON-RPC processes. A process pool
  (one per tool and workspace) keeps the tree-kill guarantee: each pooled process is tracked and
  killed by exact PID on close.
- **Quota service.** Normalizes every signal into one `{ window, utilization, resetsAt, source }`
  model: Claude `rate_limit_event`, Codex `account/rateLimits/read`, HTTP headers, parsed wall
  text, and local wall history. Prediction uses the recent burn rate (utilization per hour) to
  estimate the time to wall.

## 3. Session format v1 (outline of docs/spec/session-v1.md)

- **Container:** NDJSON, one record per line, with an initial
  `{"type":"session","spec":"session/1","id","created","producer"}` header. It's append-only, and a
  torn last line is tolerated.
- **Records:** `turn` (role, text, actor = tool/model, ts), `native` (tool, id, kind:
  thread/session/conversation), `note` (goal/decision/fact/done/open/next/file, pinned), `handoff`
  (from, to, sections, source: skeleton/model/checkpoint), `workspace` (repo root hash, branch,
  HEAD, diff stat, changed files, test command + result summary, plan/todos), `command` (argv
  summary, exit code, duration, redacted), `checkpoint`, `quota` (snapshot).
- **Rules:** unknown record types and `x-*` fields must be preserved and ignored (forward
  compatible). Redaction is mandatory before write. Paths inside a repo are relative.
  Timestamps are ISO-8601.
- **JSON Schema** for every record (`docs/spec/session-v1.schema.json`), a **conformance kit**
  (`cli-baton/spec`: valid and invalid fixtures, round-trip tests), and an **import/export**
  command (`cli-baton session export|import`). Importing **existing Claude Code / Codex session
  files** from your own machine happens only on explicit command, never automatically.
- The current JSONL store migrates to v1 with a one-way upgrade (0.1 records map 1:1).

## 4. MCP server (`cli-baton mcp`)

stdio server (MCP SDK). Tools: `baton_run` (alias/target, prompt, sessionId, schema), `baton_handoff`
(continue a session on another target, returns the handoff text), `baton_sessions` (list/get/note),
`baton_status`, `baton_quota`. Results carry the target used, attempts and cooldowns. It is
**read-only by default**: `mode: agent` via MCP needs an explicit `--allow-agent` flag, and the
called CLI keeps its own permission settings. Each tool gets a setup doc (Claude Code `claude mcp
add`, Codex `config.toml` `[mcp_servers]`, Gemini `settings.json`), verified for real, plus the
MCP Inspector in CI.

## 5. Coding handoff

- **The workspace recorder** captures state at every turn boundary in agent mode: `git status`,
  the diff stat plus a bounded unified diff of changed files, the last test command and its
  summarized result (parsed from common runners: node:test, jest, vitest, pytest, go test, cargo),
  plan/todos (from the agent's own todo events where the driver exposes them, such as Claude
  `TodoWrite` and Codex plan items, else from the handoff skeleton), and the commands run, all
  redacted.
- **The handoff for coding** is ordered: goal → plan with checked/unchecked steps → current diff
  summary → failing tests with excerpts → decisions → next step.
- **The demo** (`examples/coding-handoff/`): a small public fixture repo with a 5-step refactor
  and hidden tests. Steps 1–2 run on Claude, then a wall (real if it happens, else the labelled
  simulated cooldown), and Codex finishes until the tests pass. Recorded, redacted transcript in
  the repo.

## 6. HandoffBench (replaces the fact quiz)

- **Tasks:** v1 has 12 coding tasks in tiny public fixture repos (multi-step refactors, bug
  fixes, feature additions, each with hidden tests) and 6 research/analysis tasks (fixed source
  documents, rubric-scored answers). Each task has a "switch point" after step k.
- **Conditions:** *baseline*, where one agent does the whole task; *switch*, where agent A does
  steps 1..k, a forced cooldown, then agent B continues from the cli-baton handoff; and a
  *no-context control*, where B starts from the task text only. Model pairs: claude→codex,
  codex→claude, codex→codex (fresh thread), plus agy and gemini when available.
- **Scores:** coding completion = hidden tests pass. Research = rubric judged by a different
  model than either agent, and spot-checked by hand. Fact retention = the offline probes from 0.1
  (kept as a sub-score). **Targets:** completion ≥ 85% of baseline; retention ≥ 95%.
- **Output:** `bench/results/<date>.json` plus `docs/bench/RESULTS.md`, with method, n, costs,
  per-pair numbers and limits. A **CI subset** replays recorded transcripts (deterministic, no
  model). Everyone can rerun it with their own CLIs: `cli-baton bench --pairs claude:codex`.
- **Honest scale:** subscription quota limits n. The first published run is roughly 12 coding ×
  2 pairs × 3 conditions = 72 agent runs, so it's a small-n report labelled as such, grown over
  time.

## 7. Quota view and scheduler

`cli-baton quota` prints a table for each provider: window, utilization, resets-at, predicted
wall, and source. `cli-baton quota --serve` starts a small local web view (127.0.0.1 + token,
auto-refresh). It's a web view rather than a native tray app, which would add heavy
dependencies on 3 OSes (see D-29). A scheduler (`cli-baton queue add|list|run`) runs queued
jobs when the needed provider is below a utilization threshold or right after a reset. It builds
on `cli-baton-jobs`. It never uses reset credits and never rotates accounts.

## 8. Safety and privacy additions

- **Redaction for sign-in and OAuth continuation links:** `accounts.google.com/...continue`,
  `?code=`, `plt=`, and OAuth state parameters. Found today in agy's real error.
- **The MCP server never exposes credentials or env.** Bug-report bundles (`cli-baton report`)
  are opt-in, redacted, shown to the user in full before saving, and **never sent anywhere
  automatically**.
- **Public commits use the no-reply author.** No local paths go in public docs (PROGRESS stays
  path-free).

## 9. Where the work happens

This repository. One branch and one pull request per milestone; maintainers merge.

## 10. Milestones

| # | Milestone | PR contents | Real verification |
| --- | --- | --- | --- |
| M1 | Drivers + probes + doctor | driver split; claude stream-json, codex exec-json + app-server (pinned schema), agy json/stream-json; text fallback; capability records; `FORMAT_CHANGED`; fixtures; nightly CI | codex, claude, agy (when eligible) |
| M2 | Session format v1 | spec, JSON Schema, store migration, export/import, conformance kit | codex sessions; import of one real Codex session (on command) |
| M3 | MCP server | `cli-baton mcp`, 5 tools, Inspector CI, setup docs | Codex, Claude Code; Gemini CLI once installed |
| M4 | ACP + Gemini | generic ACP driver; agy acp; gemini headless + ACP | Gemini installed; agy eligible |
| M5 | Coding handoff | workspace recorder, coding handoff, demo repo | Claude→Codex demo with tests passing |
| M6 | HandoffBench | tasks, runner, CI replay subset, RESULTS.md | first real run (budgeted, reported) |
| M7 | Quota view + scheduler | `quota`, `--serve`, prediction, queue | Claude + Codex official signals |
| M8 | Beta kit | issue templates, `cli-baton report`, BETA.md, fixes | 5+ testers |
| M9 | 1.0 hardening | coverage ≥ 90%, docs pass, clean-container quickstarts (GitHub runners), release notes | maintainer approval |

## 11. Risks

| Risk | Plan |
| --- | --- |
| **Subscription quota limits real verification** | Real calls are kept small and reported per milestone; the quota view shows what's left. |
| **A backend's account isn't eligible or signed in** | That backend is verified against fakes only until it is, and reports say so. |
| **Gemini CLI not installed on the development machine** | Gemini features stay fakes-only until it's installed and signed in. |
| **Codex app-server is experimental** | Pin the generated schema per version, fall back to `exec --json`, and catch drift in nightly CI. |
| **Fast-moving SDKs** (Agent SDK 0.3.x, Codex SDK 0.175) | Optional peers only; probe at runtime. |
| **Bench n is small; model judges are biased** | Coding scored by tests (objective); judge models differ from the agents; publish n, variance and limits. |
| **Beta testers** | M8 provides the kit; 1.0 waits for their reports. |
| **Vendors build cross-tool handoff themselves** | The open format and benchmark keep cli-baton useful as the neutral reference. |
| **Terms of service** | Official interfaces only, no account rotation, no reset-credit spending, user-owned logins. |

## 12. Decisions (logged in DECISIONS.md)

- **D-28** The Claude Agent SDK is an *optional* driver. The default driver speaks stream-json
  directly, the same protocol the SDK uses, with zero dependencies.
- **D-29** The quota view is a local web page, not a native tray app (no Electron/Tauri
  dependency on 3 OSes). A tray wrapper can come later.
- **D-30** The public repo becomes the working home; one PR per milestone; the private branch
  is frozen.
- **D-31** Never call `account/rateLimitResetCredit/consume`, or anything that spends or
  extends quota.
- **D-32** The bench's coding completion is judged only by hidden tests; LLM judges are used only
  for research tasks, never the same model as the agents.

