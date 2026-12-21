# cli-baton: design

Status: **implemented in 0.1.0.** Where the build departed from this design, the reason is logged in
[DECISIONS.md](DECISIONS.md) (D-9 onward).

---

## 1. What it is

An npm library that a developer adds to any project that calls AI CLIs (`claude`, `codex`,
`agy`, `gemini`) or AI APIs. It gives one call surface:

```js
import { createGateway } from "cli-baton";

const gw = await createGateway();                     // auto-detects CLIs and API keys
const r  = await gw.run("best", "Plan the migration", { sessionId: "migrate-db" });
// Claude hits its session limit on turn 7 → the same session continues on Codex,
// rehydrated with a structured handoff. The caller's code does not change.
```

Three things make it worth installing instead of writing your own spawn/parse/retry code:

1. **Correct process handling on every OS.** Spawning a CLI, sending the prompt on stdin,
   timing out, killing the whole process tree on abort, and parsing each CLI's output and
   error formats.
2. **Quota-aware failover.** Errors fall into classes, and the reset time is parsed from the
   provider's own text ("resets 5:10am", "Resets in 163h20m53s", "try again at 4:42 AM").
   Cooldowns are shared across every process on the machine, because quotas belong to the
   account, not the process.
3. **Portable context.** This is what sets it apart. The gateway owns a vendor-neutral
   transcript, so a session survives a backend switch. Each request's context is compiled to
   fit the target, with a trace of what was kept or cut.

**What it is not:** a hosted service, a reseller of quota, or a way around limits. Each user
runs it on their own machine with their own CLIs, logins and keys. There is no account
rotation, and a quota wall is respected until its parsed reset. The README states that users
must follow their providers' terms.

## 2. Principles

- **Library first.** `createGateway()` runs in the caller's process with no server and no
  daemon. Server mode is a thin layer on top.
- **Small core.** Runtime dependencies: `ajv` + `ajv-formats` (schema validation) and `yaml` (config files). Nothing native. The job runner
  and the learning layer move to separate packages.
- **No surprises in the host process.** The gateway writes no files unless state is enabled
  (§8). It never prints to stdout, never installs global handlers, and never emits Node
  warnings. That last point rules out `node:sqlite` in core (see D-3).
- **Never escalate.** The gateway never adds permissions a CLI doesn't already have. In
  agent mode (§4.4) the CLI's own permission config applies unchanged.
- **Deterministic where it matters.** Token estimates, context fitting, handoff skeletons and
  the eval run without calling a model.
- **Every error is actionable.** Each one carries a class, a code, a message and a `hint`
  (§5).

## 3. Architecture

```
                ┌───────────────────────── cli-baton (core) ──────────────────────────┐
 caller ──run──▶│ Gateway ─▶ Resolver ─▶ Router (attempt loop) ─▶ Adapter.invoke/stream │──▶ claude / codex / agy / gemini CLI
  (or server)   │   │           │            │   ▲                     │                │──▶ Gemini API / DeepSeek / OpenAI-compat / Ollama
                │   │           │            │   └─ classify + parseReset (core + adapter)
                │   │           ▼            ▼                                          │
                │   │     ContextCompiler  CooldownStore (machine-wide, file-locked)    │
                │   ▼           ▲            BudgetMeter (in-memory + optional ledger)  │
                │ SessionStore ─┘  ◀── Handoff builder (skeleton + optional model pass) │
                │ (project dir)      Memory renderer (.clibaton/memory.md → *.md)     │
                └──────────────────────────────── events ───────────────────────────────┘
   cli-baton/server  : OpenAI-compatible HTTP on 127.0.0.1 + token (uses the same Gateway)
   cli-baton/testing : adapter conformance kit + fake CLIs
   cli-baton-jobs   : the job runner (separate package)
   cli-baton-learn  : feedback, scoreboards, learned routing, bench (separate package)
```

### Package layout (npm workspaces, one repo)

| Package | Contents |
| --- | --- |
| `cli-baton` | core, the 8 adapters, `./server` and `./testing` subpath exports, the `cli-baton` bin (`serve`, `doctor`, `detect`, `memory render`, `sessions`) |
| `cli-baton-jobs` | job store, worker, supervisor, playbooks (from `src/jobs/`) |
| `cli-baton-learn` | feedback, scoreboards, policy, digest, bench, `/rate` page (from `src/learn/`, `src/bench.js`) |
| `clients/python` | `cli_baton` Python client for server mode (stdlib only) |

## 4. Public API

### 4.1 Creating a gateway

```ts
function createGateway(opts?: GatewayOptions): Promise<Gateway>;

interface GatewayOptions {
  config?: GatewayConfig | string;        // object, or a path to .json/.yaml; default: look for
                                          // ./clibaton.config.{json,yaml}, else auto-detect
  detect?: boolean | DetectOptions;       // default true when no targets are configured
  adapters?: Adapter[];                   // extra / replacement adapters
  stateDir?: string | false;              // project state (sessions, memory); default ./.clibaton
  sharedStateDir?: string | false;        // machine-wide state (cooldowns); default per-OS user cache dir
  env?: Record<string, string>;           // default process.env (never logged)
  logger?: Logger;                        // default: silent
  now?: () => number;                     // for tests
}
```

**Auto-detect:** find `claude`, `codex`, `agy` and `gemini` on PATH. On Windows, npm `.cmd`
shims are resolved to their underlying Node entry point. Read `GEMINI_API_KEY(S)`,
`DEEPSEEK_API_KEY`, `OPENAI_API_KEY` + `OPENAI_BASE_URL`, and `OLLAMA_HOST` (or a local Ollama
answering on 11434). Each available backend becomes targets, and default aliases are built from
what was found: `best`, `fast`, `cheap`, `code`, `long-context`. `gw.detected` explains each
decision; `npx cli-baton detect` prints it.

### 4.2 Calls

```ts
interface Gateway {
  run(model: string, input: Input, opts?: RunOptions): Promise<RunResult>;
  stream(model: string, input: Input, opts?: RunOptions): RunStream;   // AsyncIterable<StreamEvent> + .result
  status(): GatewayStatus;                // targets (ready / cooling until / over-budget / unavailable), aliases
  on(event: GatewayEventName, fn): () => void;
  sessions: SessionApi;                   // get, list, delete, note, handoff, export
  memory: MemoryApi;                      // read, render, status
  close(): Promise<void>;                 // aborts in-flight calls, kills process trees, flushes state
}

type Input = string | Message[] | { messages?: Message[]; context?: ContextSource[] };

interface RunOptions {
  schema?: JSONSchema;                    // native structured output where supported, always validated
  validate?: { rules: Rule[] };           // x_validate rules, kept as-is
  sessionId?: string;                     // portable session (§6)
  context?: ContextSource[];              // extra sources for the compiler (§7)
  budget?: { usd?: number; inputTokens?: number; outputTokens?: number };
  mode?: "completion" | "agent";          // §4.4, default "completion"
  cwd?: string;                           // agent mode only
  signal?: AbortSignal;
  timeoutMs?: number;
  temperature?: number; maxTokens?: number;
  cache?: boolean;
  tags?: Record<string, string>;          // e.g. { slice: "en", project: "x" }; events and ledger only
}

interface RunResult {
  text: string; data?: unknown;           // data = parsed + validated JSON when schema is set
  target: string; model: string;
  sessionId?: string; handoff?: HandoffInfo;   // set when this call rehydrated on a new backend
  usage: { input: number; output: number; estimated: boolean };
  cost: { usd: number; basis: "reported" | "estimated" | "subscription" | "cache" };
  attempts: Attempt[];                    // every target tried, with class, reason and cooldown
  trace?: ContextTrace;                   // what the compiler kept and cut (§7)
  latencyMs: number; requestId: string;
}
```

`"@<target-id>"` pins a single target with no failover, as it does today.

**Events:** `attempt`, `cooldown` (target, until, class, parsedReset), `failover`,
`handoff` (from, to, retained sections), `checkpoint`, `budget`, `context.trimmed`, `result`,
`error`. Each event is a plain object that has been through redaction.

### 4.3 Streaming

`stream()` yields `{type:"text", delta}`, `{type:"attempt", ...}` and `{type:"done", result}`.
Failover is only possible **before the first text delta**. Once tokens have reached the caller,
a failure surfaces as a `GatewayError` with class `stream-interrupted` and partial text attached.
Rewriting text the caller has already seen would be a lie. Backends without native streaming
are emulated: one delta when the call completes.

### 4.4 Modes

- **`completion` (default):** what the gateway does today. Text in, text out. CLIs run with
  tools disabled in a neutral temp directory, so they don't pick up the host project's context
  by accident (current flags: `--tools ""`, `--sandbox read-only`, `--disable shell_tool`, …).
- **`agent`:** the CLI runs in `cwd` with whatever tools and permissions the *user's own CLI
  config* allows. Read-only agent turns add no permission flags; an editing turn runs in the
  permission mode the user chose (auto, full or safe; D-184, D-188). The handoff (§6) adds workspace
  state: `git status`, the diff stat, and files touched since the session started. This is the
  mode for "start a coding task on Claude, finish on Codex".

## 5. Errors

One class with a stable shape:

```ts
class GatewayError extends Error {
  cls: "transient" | "quota" | "auth" | "bad-output" | "budget" | "invalid-request" | "config"
     | "cancelled" | "timeout" | "context-overflow" | "stream-interrupted" | "exhausted" | "other";
  code: string;        // stable, e.g. "CLAUDE_SESSION_LIMIT", "CODEX_NOT_FOUND", "ALL_TARGETS_COOLING"
  message: string;     // what happened, redacted
  hint: string;        // what to do, e.g. "Run `codex login`, or remove codex from the alias."
  retryAt?: number;    // earliest parsed reset across attempts
  target?: string; attempts?: Attempt[]; partialText?: string;
}
```

The classifier and reset parser in `src/errors.js` become the defaults. Each adapter can
override them with `classifyError` and `parseReset` hooks, so new CLIs don't need core
changes. A table-driven test file covers every code (message → class, code, hint, reset).

## 6. Portable sessions

### 6.1 Model

The gateway owns the conversation. A session is an append-only JSONL file:
`.clibaton/sessions/<id>.jsonl`.

```
{type:"meta",    id, createdAt, goal?, mode, cwd?}
{type:"turn",    role:"user"|"assistant"|"tool", text, target?, ts, tokensEst}
{type:"native",  target, nativeId}                  // e.g. Claude session id, Codex thread id
{type:"note",    kind:"decision"|"done"|"open"|"next"|"file"|"fact", text, pinned?}
{type:"handoff", from, to, sections, tokensEst, source:"skeleton"|"model"|"checkpoint"}
{type:"checkpoint", target, reason, handoff}
```

JSONL is append-only and survives crashes: a torn last line is ignored on load. Sessions are
redacted before they are written.

### 6.2 One call inside a session

1. Load the session. Choose the target through normal routing.
2. **Same backend as the last turn, and it supports native resume:** send only the new user
   turn with the native session id. This is cheap and keeps the CLI's own prompt caching.
3. **Different backend, or no native resume:** *rehydrate*. Build a handoff (§6.3), then send
   compiled context (§7) of handoff + recent turns verbatim + the new turn. Start a native
   session on the new target and record its id.
4. Append the user turn, the assistant turn and any native id. Extract notes (§6.4).

Native resume support (to be verified against installed versions in M3; current local versions
are claude 2.1.319 and codex 0.162.1): Claude Code `--session-id` / `--resume <id>` with
`--output-format json` returning `session_id`; Codex `codex exec resume <id>`; agy has none
known (always rehydrates); Gemini CLI to be checked. HTTP APIs are stateless: they always get
the compiled transcript, which is "native" for them.

### 6.3 The handoff

The handoff has a fixed set of sections, rendered as a compact Markdown block that every model
reads well:

```
## Session handoff (continuing from claude-opus-5-5; 14 turns so far)
Goal: …
Decisions: - … (why)
Done: - …
Open items: - …
Next step: …
Key files: src/db.ts (schema changed), migrations/007.sql (new)
Facts: - Postgres 16, no downtime allowed …
Earlier turns (summary): …
```

It is built in two layers:

- **Skeleton (always, deterministic, no model call):** goal = the session's `goal`, or else the
  first user turn. Pinned notes and explicit `gw.sessions.note()` calls go in verbatim. Files are
  extracted from turns (path patterns) and, in agent mode, from git. A rule-based extractor finds
  decisions and facts ("we'll use …", "decided", "must", "don't", numbers with units, versions,
  names in backticks). Older turns are cut to their first and last sentences.
- **Model enrichment (optional, default on when a cheap target is ready):** a structured call
  (JSON schema = the sections) to a `summarizer` alias, with the skeleton as a floor. A section
  only ever *gains* items: the model can't drop pinned or skeleton facts. Model output is
  validated and cached per (session, turn count).

**Pre-wall checkpoint.** A key point: because the gateway owns the transcript, a handoff can
always be built *after* a wall. The checkpoint only adds quality, letting the backend that
holds the most context write the summary while it still can. Triggers:

| Signal | Source |
| --- | --- |
| The CLI prints a usage warning ("approaching your limit", percentages) | adapter `quotaSignal(result)` hook, parsed from output |
| HTTP rate-limit headers (`x-ratelimit-remaining-*`) under a threshold | HTTP adapters |
| The gateway's own history: calls/tokens used since the last observed reset, against the usage at which earlier walls hit | cooldown store (records usage at each wall) |
| The session transcript exceeds 70% of the current target's context window | context compiler |

When one fires, the next call in that session asks the *current* target for an enriched
handoff (one extra cheap call) and stores it as a `checkpoint`. Checkpoints are rate-limited:
at most one per N turns. Signals are best-effort. If none fire, the post-wall skeleton plus
model enrichment from another target still applies.

### 6.4 Notes API

```ts
gw.sessions.note(id, { kind: "decision", text: "Use logical replication", pinned: true });
```

Explicit notes are what a careful developer uses so critical facts never depend on extraction.
Pinned notes are never dropped by the compiler.

## 7. Context compiler

### 7.1 Sources

```ts
interface ContextSource {
  id: string;
  kind: "system" | "memory" | "handoff" | "file" | "history" | "tool-result" | "note" | "user";
  text: string | (() => string | Promise<string>);   // lazy: files are read only if they might fit
  pinned?: boolean;          // never dropped; overflow → context-overflow error with a hint
  priority?: number;         // 0..100, default by kind
  recency?: number;          // turn index or ts; newer history scores higher
  shrink?: ("truncate-middle" | "head" | "tail" | "summary")[];   // allowed degradations
}
```

### 7.2 Fitting

Budget = `min(target.contextWindow − reserved output − safety margin, opts.budget.inputTokens,
tokens affordable under opts.budget.usd)`. Algorithm:

1. Estimate every source (§7.3). Sum the pinned ones. If they exceed the budget, throw
   `context-overflow` with the per-source sizes and a hint (unpin, choose `long-context`,
   or shrink the file).
2. Score the rest: `priority × kindWeight × recencyDecay`. Greedy by score density
   (score/token). A source that doesn't fit is tried at each allowed degradation in turn,
   then dropped.
3. Assemble in canonical order: system → memory → handoff → notes → files → tool results
   → history (old→new) → user. Canonical order keeps prefixes stable for provider prompt
   caching.
4. Return a `ContextTrace`: per source, `{id, kind, tokensEst, action: "kept"|"truncated"|
   "summarized"|"dropped", reason, score}` plus totals. It's exposed on `RunResult.trace` and
   the `context.trimmed` event.

The same request compiles to different prompts for different targets. It is recompiled on
every failover attempt, because the window differs per target.

### 7.3 Deterministic token estimates

No tokenizer dependency. The estimate is a byte-class heuristic: ASCII word chars, whitespace,
punctuation, CJK and other non-ASCII are counted separately, with per-family coefficients for
`anthropic`, `openai`, `gemini` and `generic`. Coefficients are fit offline against published
tokenizers and checked into a table. The estimate errs high (~+8%), and adapters report real
usage, which is logged next to the estimate so the error is measurable. One linear pass over
the bytes: the target is <50 ms for 200k tokens (~800 KB), measured in CI.

## 8. State

| State | Where | Why |
| --- | --- | --- |
| Cooldowns (+ usage at each wall) | shared dir (or `CLI_BATON_STATE_DIR`): `%USERPROFILE%\.cli-baton\state` (D-192) / `~/Library/Caches/cli-baton` / `$XDG_STATE_HOME/cli-baton` | quotas belong to the account; every project and process on the machine must see one wall; not `%LOCALAPPDATA%`, which Store apps redirect |
| Sessions, handoffs, checkpoints | `./.clibaton/sessions/` | they belong to the project; gitignored by default |
| Memory source | `./.clibaton/memory.md` | committed by the user if they want |
| Ledger (optional) | `./.clibaton/ledger.jsonl` | off by default; on with `ledger: true` |
| Response cache | memory only | nothing on disk unless asked |

The shared cooldown file uses atomic write-rename plus a lock file with a stale-lock timeout,
so concurrent processes don't lose updates. `stateDir: false` runs fully in memory (tests,
serverless).

## 9. Unified project memory

- The single source is `.clibaton/memory.md`, plain Markdown. Optional per-tool sections use
  `<!-- only: claude -->`.
- **Inject (default when the file exists):** memory becomes a pinned `memory` source for every
  call. No files are written.
- **Render (opt-in):** `gw.memory.render()` / `npx cli-baton memory render` writes CLAUDE.md,
  AGENTS.md and GEMINI.md. Each file is written only if it doesn't exist or carries the
  generated header (`<!-- generated by cli-baton from .clibaton/memory.md; edit that file -->`).
  A hand-written file is never overwritten. With `--block`, the gateway manages only a marked
  block (`<!-- cli-baton:begin --> … <!-- cli-baton:end -->`) inside an existing file and
  leaves the rest byte-for-byte. `memory status` shows drift.

## 10. Adapter SDK

### 10.1 Contract

```ts
interface Adapter {
  id: string;                               // "claude", "my-cli"
  kind: "cli" | "http";
  detect?(ctx: DetectContext): Promise<DetectedTarget[]>;     // for zero-config
  capabilities(target: Target): Capabilities;
  invoke(req: InvokeRequest, ctx: InvokeContext): Promise<InvokeResult>;
  stream?(req: InvokeRequest, ctx: InvokeContext): AsyncIterable<StreamChunk>;
  classifyError?(err: unknown, ctx): Classification | undefined;  // undefined → core classifier
  parseReset?(text: string, now: Date): number | null;            // null → core parser
  quotaSignal?(res: InvokeResult): QuotaSignal | null;            // pre-wall checkpoint input
  health?(ctx): Promise<HealthReport>;                            // used by `doctor`
}

interface Capabilities {
  contextWindow: number; maxOutput: number;
  structuredOutput: "native" | "prompt";   // "prompt" = core adds schema instructions + validates
  nativeResume: boolean; streaming: boolean; agentMode: boolean;
  maxPromptChars?: number;                 // e.g. agy's command-line cap
  tokenFamily: "anthropic" | "openai" | "gemini" | "generic";
  cost: { billing: "metered" | "subscription" | "free"; inputPerM?: number; outputPerM?: number };
  quotaScope: "target" | "provider";       // account-wide walls (existing quota_scope)
}

interface InvokeContext {
  spawn(opts: SpawnOptions): Promise<ProcessResult>;   // tree-kill on abort/timeout, output caps
  fetch: typeof fetch;                                 // with the gateway's signal and timeout
  tmpDir(): Promise<string>;                           // removed after the call
  redact(s: string): string;
  signal: AbortSignal; timeoutMs: number; env: Record<string, string>; log: Logger;
}
```

Adapters **must** spawn through `ctx.spawn`. That is how the no-orphans guarantee covers
third-party adapters, and the conformance kit checks it.

### 10.2 Shipped adapters

| Adapter | From | Notes |
| --- | --- | --- |
| `claude` | `src/adapters/claude.js` | refuses to run when `ANTHROPIC_API_KEY` is set (kept); native resume |
| `codex` | `src/adapters/codex.js` | refuses `CODEX_API_KEY` (kept); `exec resume` |
| `agy` | `src/adapters/agy.js` | command-line length cap; exit code 3 = quota (kept) |
| `gemini-cli` | new | not installed here: built against a fake, plus a smoke test on a machine that has it |
| `gemini-api` | `src/adapters/gemini.js` | multi-key handling kept *only* as "use the next configured key after a transient error". Keys that belong to separate accounts are the user's business, but the README forbids using several keys to evade one account's quota (see D-7) |
| `deepseek` | `src/adapters/deepseek.js` | on top of `openai-compatible` |
| `openai-compatible` | new, from `http.js` | base URL + key; covers OpenAI, OpenRouter, LM Studio, vLLM, … |
| `ollama` | new | `/api/chat` streaming; `detect` probes `OLLAMA_HOST` |

### 10.3 Conformance kit (`cli-baton/testing`)

`runAdapterConformance(adapter, { fake })` registers `node:test` cases. They check that:
capabilities are valid; `invoke` returns text + usage; a schema request yields valid JSON or a
`bad-output`; abort kills the process *tree* within 2 s with no orphans (the fake spawns a
grandchild and the kit checks it is gone); a timeout maps to class `timeout`; quota, auth and
transient fixtures classify correctly; reset parsing works on the adapter's fixtures; streaming
order holds; secrets in errors are redacted. The kit ships `createFakeCli({ scenario })`, a
scriptable fake CLI (the existing `tests/fakes` generalized), so third-party authors can test
without real logins.

## 11. Cross-platform process control

The current code has a real gap: **on macOS and Linux, `killTree` kills only the direct child**,
so a CLI that spawns workers leaves orphans. New behavior:

- POSIX: spawn with `detached: true` (new process group). Abort sends `SIGTERM` to `-pgid`,
  then `SIGKILL` to `-pgid` after a 2 s grace period. A parent exit handler kills live groups.
- Windows: `taskkill /T /F` (kept), with a fallback to `child.kill()`. 
- Binary discovery: a PATH + PATHEXT search in JS. A Windows `.cmd` npm shim is parsed to find
  its Node entry point, which generalizes today's `findCodexJs`. Env overrides
  (`CLAUDE_BIN`, …) are kept.
- Chaos tests (CI, all 3 OSes): kill mid-call, abort during output, a grandchild that ignores
  SIGTERM, malformed or partial JSON, a huge stdout, a quota wall mid-session. After each, the
  test checks that no PID in the fake's tree is alive.

## 12. Resolved questions

1. **Name.** `cli-gateway` was taken on npm; the project is published as `cli-baton` (the
   handoff is its signature), with `cli-baton-jobs` and `cli-baton-learn`.
2. **Agent mode** ships in v1. The gateway never adds permissions; the CLI's own config applies.
3. **CI** runs on Windows, macOS and Linux, on Node 22 and 24.

## 13. Quality bar → how it's measured

| Bar | Mechanism |
| --- | --- |
| No orphans, every OS | conformance + chaos tests check grandchild PIDs, on the CI matrix |
| No secrets in logs, ledger or handoffs | the redaction suite seeds fake keys (`sk-…`, `AIza…`, bearer tokens, `.env` values) into prompts, errors and CLI output, then greps every artifact the gateway wrote |
| Handoff retention ≥ 90% of the no-switch baseline | §14 |
| Coverage ≥ 85% (core) | `node --test --experimental-test-coverage`, enforced by a script; no extra dependency |
| < 20 ms overhead per call | bench: `run()` against an in-process fake adapter, p95 over 1000 calls, in CI |
| Compile 200k tokens in < 50 ms | bench: 40 sources, 800 KB, p95, in CI |
| Every error has class, code, hint | a test walks the error-code table and asserts each code is produced by a scenario and has a non-empty hint |
| Types | JS with JSDoc → `tsc --emitDeclarationOnly` emits `.d.ts` (`typescript` is a devDependency only); `examples/*.ts` are type-checked in CI |
| Release-ready | `npm publish --dry-run` + `npm pack` contents check + `publint` in CI |

## 14. Handoff eval

- **Dataset:** 30 scripted multi-turn tasks (8–20 turns each): a DB migration, an API design, a
  bug hunt, a doc rewrite, a data-cleaning plan, … Each turn is marked with the **key facts**
  it introduces (decisions, constraints, names, numbers, file paths) and later turns that
  *supersede* facts ("actually use Postgres 17"). Every task has 5–12 probe questions with
  expected answers.
- **Run:** for each task, (a) baseline: the whole transcript on one backend; (b) switched: a
  fake quota wall at turn k (k ∈ {⅓, ½, ⅔} of the task), so the session rehydrates on another
  backend.
- **Scoring in CI (deterministic):** an *oracle fake backend* answers probe questions only from
  facts literally present in its prompt. Retention = probes answered correctly when switched ÷
  probes answered correctly in baseline. This measures what the gateway controls: whether the
  rehydrated prompt *contains* the right, current facts within budget. Superseded facts count
  as wrong.
- **Recorded transcripts:** a few real sessions recorded once with real CLIs (smoke budget),
  redacted, and replayed through the same pipeline.
- **Live eval (manual, not CI):** the same dataset with real models answering the probes and an
  LLM judge. Reported, but it doesn't gate CI because it's nondeterministic and costs quota.
- Target: ≥ 90% at every k, skeleton-only (no model enrichment), so CI needs no model. The
  enriched number is reported separately.

## 15. Origins

cli-baton grew out of a single-user prototype that routed one person's subscriptions and keys.
The router, error classes, reset-time parsing and adapters were refactored from it rather than
rewritten. Anything tied to that one setup (its job store, dashboards, soak tests, Windows
launchers) was left out or moved into the companion packages.

## 16. Milestones

| # | Milestone | Done when |
| --- | --- | --- |
| M1 | Workspace + core extraction: errors with codes/hints, process (POSIX groups), adapter contract, router decoupled from HTTP, config from object/file, auto-detect | existing tests ported and green; conformance kit runs on claude/codex/agy fakes |
| M2 | All 8 adapters + conformance kit + chaos suite + shared cooldown store | conformance green for 8; chaos green on Windows |
| M3 | Sessions: JSONL store, native resume, skeleton handoff, notes, events | demo: Claude → fake wall → Codex with context |
| M4 | Context compiler + token estimator + trace; rehydration uses it | 200k-token bench < 50 ms; eval harness built |
| M5 | Handoff eval dataset (30 tasks) + model enrichment + pre-wall checkpoints | retention ≥ 90% skeleton-only |
| M6 | Memory (inject + render + block mode) | never-overwrite tests green |
| M7 | Server mode + Python client + streaming | OpenAI SDK e2e test against `serve` |
| M8 | Split jobs/learn packages | each package's tests green on its own |
| M9 | Docs, examples, types, coverage, benches, CI matrix, release files | quickstart from a clean folder; `publish --dry-run`; CI green on 3 OSes (needs the push from Q4) |

## 17. Risks

| Risk | Mitigation |
| --- | --- |
| CLI output formats change without notice | parsing lives in adapters with fixture tests; `doctor` checks versions; failures classify as `bad-output` and fail over instead of crashing |
| Provider terms: automated use of subscription CLIs | each user runs their own logins locally; no rotation, no evasion; walls are respected; the README tells users to check their providers' terms |
| A handoff loses something important | pinned notes and an explicit notes API; the eval measures it; the trace shows what was cut; a handoff only ever adds to the skeleton |
| Handoffs leak secrets into another vendor's prompt | redaction runs before session writes and on handoff text; tested |
| Native resume flags differ by CLI version | capability detection at startup (`--help` probe, cached); falls back to rehydration |
| Token estimates are off | conservative coefficients + safety margin; real usage logged next to the estimate |
| Scope: this is a large goal | milestones are ordered so each one is a usable release. M1–M3 is already a credible v0.1 |
| Pre-wall signals are weak for CLIs | the checkpoint is an optimization; correctness relies on the post-wall handoff built from the gateway's own transcript |

## 18. Decisions taken in this design

- **D-1** Library first; server mode is a subpath export of the same package.
- **D-2** JS + JSDoc with generated `.d.ts` rather than a TypeScript rewrite: reuse over rewrite, and no build step at runtime.
- **D-3** No `node:sqlite` in core: it prints an ExperimentalWarning into the host process. State is JSONL + atomic JSON files.
- **D-4** Cooldowns are machine-wide; sessions are per project.
- **D-5** Streaming failover only happens before the first delta.
- **D-6** The handoff eval in CI measures prompt *content* with an oracle fake; live model quality is reported separately.
- **D-7** Multiple Gemini keys are supported only as separate configured credentials. The README forbids using them to evade one account's limits.
- **D-8** Learning ships in its own package and stays disabled by default.
