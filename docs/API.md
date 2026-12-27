# API reference

```js
import { createGateway, GatewayError, defineAdapter } from "cli-baton";
import { serve, resolveToken } from "cli-baton/server";
import { runAdapterConformance, createFakeCli, createFakeHttp, fakeAdapter } from "cli-baton/testing";
```

Full TypeScript definitions ship in `types/`.

## `createGateway(options?) → Promise<Gateway>`

| option | default | |
| --- | --- | --- |
| `config` | `./clibaton.config.{json,yaml}`, else auto-detect | object, or a path to a JSON/YAML file |
| `detect` | `true` when no targets are configured | find installed CLIs and env keys; `{ adapters: [...] }` limits it |
| `adapters` | built-ins | extra or replacement adapters (`defineAdapter`) |
| `stateDir` | `<cwd>/.clibaton` | sessions, memory, ledger; `false` = in memory |
| `sharedStateDir` | per-OS user cache dir | machine-wide cooldowns and spend; `false` = in memory |
| `cwd` | `process.cwd()` | |
| `env` | `process.env` | what adapters see (keys, PATH); never logged |
| `secrets` | `[]` | extra values to redact |
| `logger` | silent | `{ debug, info, warn, error }` |
| `routingPolicy` | none | `{ orderFor(alias, slice, targets, { explore }) }` (see `cli-baton-learn`) |

### Config

```yaml
# clibaton.config.yaml
targets:
  claude-opus:  { adapter: claude, model: opus }
  codex:        { adapter: codex }
  local:        { adapter: ollama, model: "llama3.2:3b" }
  openrouter:   { adapter: openai-compatible, baseUrl: https://openrouter.ai/api/v1, apiKeyEnv: OPENROUTER_API_KEY, model: "anthropic/claude-sonnet", cost: { billing: metered, inputPerM: 3, outputPerM: 15 } }
aliases:
  best: [claude-opus, codex, openrouter]
  cheap: { targets: [local, codex], system: "Be brief." }
budgets:
  openrouter: { daily_usd: 2, monthly_usd: 20 }   # keyed by provider (defaults to the adapter id)
cooldowns: { transient_ms: 300000, timeout_ms: 120000, quota_fallback_ms: 1800000, auth_ms: 600000 }
timeouts: { cli_ms: 300000, http_ms: 180000 }
concurrency: { cli: 2, http: 8 }
session: { recent_turns: 6, checkpoint_every_turns: 8, enrich: true, summarizer: null }
ledger: false
```

Target fields: `adapter` (required), `model`, `provider` (targets with the same provider share
walls and budgets), `bin`, `baseUrl`, `apiKeyEnv`, `effort`, `timeoutMs`, `concurrency`,
`contextWindow`, `maxOutput`, `maxPromptChars`, `tokenFamily`, `quotaScope`, `cost`,
`allowApiKey`, `extraArgs`, `driver` (pin a driver instead of the probed one: `stream-json`/`json` for claude, `exec-json`/`app-server`/`text` for codex, `json`/`text` for agy).

A config file that cli-baton finds in the project by itself may not set `bin`, `args`, `extraArgs`,
`baseUrl`, `apiKeyEnv` or `allowApiKey` (it may come from somebody else's repository): they are left out,
and `gw.settingNotes` says so. Pass the file by name (`config: "./clibaton.config.yaml"`, or `--config`) to use them.

**Subscription safety:** the `claude` and `codex` adapters refuse to run while `ANTHROPIC_API_KEY`
or `CODEX_API_KEY` is set (`API_KEY_CONFLICT`). With those set, the CLI would bill the API instead
of your subscription. Set `allowApiKey: true` on the target if that's what you want.

## `gw.run(model, input, options?) → Promise<RunResult>`

- `model`: an alias (`"best"`), or `"@<target-id>"` to pin one target with no failover.
- `input`: a string, a message array (`[{ role, content }]`, last one from the user), or
  `{ messages }`. With `sessionId`, pass only the new user turn.

| option | |
| --- | --- |
| `schema` | JSON Schema (Draft-07). Native structured output where supported, always validated (`data` holds the parsed value). |
| `validate` | `{ rules: [{ path, length, minLength, maxLength, pattern, nonEmpty, equals, oneOf }] }` |
| `sessionId` | portable session ([CONTEXT.md](CONTEXT.md)) |
| `context` | extra `ContextSource[]`: files, tool results, notes |
| `system` | extra system text |
| `budget` | `{ usd, inputTokens }`: skip targets that would exceed it; cap the compiled context |
| `mode` | `"completion"` (default: tools off, neutral working dir) or `"agent"` (CLI runs in `cwd` with its own tools and permissions) |
| `cwd` | agent mode working directory |
| `signal` | `AbortSignal`: stops the call and kills the CLI's process tree |
| `timeoutMs`, `temperature`, `maxTokens` | |
| `cache` | force the in-memory cache on or off (default: on when `temperature === 0`, never for sessions) |
| `tags` | `{ slice, … }`: labels for events and routing policies |
| `explore` | `false` = never use an exploration order |
| `checkpoint` | `false` = no pre-wall checkpoint for this call |

`RunResult`: `text`, `data`, `target`, `model`, `alias`, `slice`, `explored`, `sessionId`,
`handoff` (`{ from, to, tokens }` when this call continued a session on another backend), `usage`
(`{ input, output, estimated }`), `cost` (`{ usd, basis }`), `attempts` (one per target tried or
skipped, with class, code, reason, cooldown end), `trace` (context compiler decisions), `latencyMs`,
`requestId`, `cached`.

### Routing

Targets are tried in alias order (or the routing policy's order). A target is skipped while it is
cooling down, over budget, unable to fit the pinned context, or (in agent mode) not agent-capable.
On an error the target cools down by class:

| class | examples | cooldown |
| --- | --- | --- |
| `quota` | "session limit · resets 5:10am", "try again at 4:42 AM", "Resets in 163h20m53s", 429 + Retry-After | until the **parsed** reset (30 min if unparseable); `quotaScope: "provider"` cools every target of that account |
| `transient` | 5xx, overloaded, network | 5 min |
| `timeout` | backend exceeded `timeoutMs` | 2 min |
| `auth` | not signed in, 401/403, no balance, model missing, CLI missing | 10 min |
| `bad-output` | invalid JSON, schema or rule failure | none: next target, this call only |

Cooldowns live in the shared state dir, so every process on the machine sees the same walls.
`gw.clearCooldown(id?)` and `npx cli-baton cooldowns clear` reset them.

## `gw.stream(model, input, options?) → RunStream`

An async iterable of `{ type: "text", delta, target }`, `{ type: "attempt", … }` and
`{ type: "done", result }`, plus `.result` (a promise). Failover happens only before the first
text delta. After that, a failure is `STREAM_INTERRUPTED` with `partialText`. Backends without
native streaming deliver the validated answer as one delta.

## Other methods

- `gw.status()`: `{ targets: [{ target, state, until, code, reason, capabilities }], aliases: [{ alias, ready, available, nextReadyAt }], detected }`
- `gw.on(event, fn) → unsubscribe`: events `attempt`, `cooldown`, `handoff`, `checkpoint`, `quota` (an official snapshot was recorded),
  `result`, `error`, or `"*"`. Payloads are redacted.
- `gw.sessions`: `get(id)`, `list()`, `delete(id)`,
  `note(id, { kind: "goal"|"decision"|"fact"|"done"|"open"|"next"|"file", text, pinned })`,
  `handoff(id, { enrich })`, `records(id)`, `export(id, { stripPaths })` (a conforming [cli-baton/session/1](spec/session-v1.md) file), `import(text, { id, from })` (a session file, or a Claude Code / Codex log with `from: "claude" | "codex"`; validated before anything is written)
- `gw.memory`: `path`, `read()`, `forTool(tool)`, `render({ tools, block, dryRun })`, `status()`
- `gw.doctor()`: one capability record per installed tool (version, drivers, the selected driver, features). Probes run `--version`/`--help` only.
- `gw.quota({ refresh })`: the latest official quota snapshot per provider, plus cooldowns. `refresh` reads Codex live from its app-server, with no model quota spent. Claude reports quota in every call, and other backends only report walls.
- `gw.setRoutingPolicy(policy | null)`, `gw.clearCooldown(id?)`
- `gw.close()`: aborts in-flight calls, kills their process trees, and waits for them

## Errors

Every failure is a `GatewayError` with `cls`, `code`, `message`, `hint` and, where it applies,
`retryAt`, `attempts`, `partialText` and `details`.

<!-- ERROR_CODES:BEGIN (generated by scripts/gen-docs.mjs from src/errors.js) -->
| code | class | hint |
| --- | --- | --- |
| `QUOTA_LIMIT` | quota | The backend's usage limit was reached. The gateway waits until the parsed reset; add more targets to the alias to keep working meanwhile. |
| `RATE_LIMITED` | quota | The provider is rate-limiting this key. Lower concurrency for this target or add another target to the alias. |
| `AUTH_REQUIRED` | auth | Sign in to the CLI once interactively (for example `claude` or `codex login`), or check the API key (Gemini CLI: GEMINI_API_KEY). |
| `INSUFFICIENT_BALANCE` | auth | The API account has no credit left. Top it up or remove the target from the alias. |
| `MODEL_NOT_FOUND` | auth | The configured model id is not available to this account. Run `npx cli-baton detect` to list models, then fix the target's `model`. |
| `CLI_NOT_FOUND` | auth | Install the CLI and make sure it is on PATH, or set its *_BIN environment variable (for example CLAUDE_BIN) to the executable. |
| `API_KEY_CONFLICT` | auth | An API-key variable is set that would make the CLI bill the API instead of your subscription. Unset it, or use the API adapter on purpose. |
| `BACKEND_UNAVAILABLE` | transient | The backend is overloaded or unreachable. The gateway retries it after a short cooldown; nothing to do unless it persists. |
| `NETWORK_UNREACHABLE` | transient | This agent can't reach its company's servers. Check the internet connection, VPN, proxy or firewall; it is tried again after a short wait. |
| `TIMEOUT` | timeout | The backend took longer than timeoutMs. Raise `timeoutMs`, shorten the input, or prefer a faster target. |
| `OUTPUT_TOO_LARGE` | bad-output | The CLI printed more than the output cap. Ask for a shorter answer or raise `maxOutputBytes` on the target. |
| `BAD_JSON` | bad-output | The backend did not return valid JSON. Simplify the schema or move targets with native structured output earlier in the alias. |
| `SCHEMA_MISMATCH` | bad-output | The JSON did not match the schema. Check the schema, or add an example to the prompt. |
| `VALIDATION_FAILED` | bad-output | The JSON failed a `validate` rule. Check the rule, or state the constraint in the prompt as well. |
| `EMPTY_OUTPUT` | bad-output | The backend returned nothing. Try again or check the CLI's own logs. |
| `PROMPT_TOO_LARGE` | other | The prompt exceeds what this backend accepts (for example a command-line length cap). Use a target with a larger input limit. |
| `BACKEND_ERROR` | other | The backend reported an error the gateway does not recognize. The message has the backend's own text. |
| `INVALID_REQUEST` | invalid-request | Fix the call arguments; the message names the field. |
| `INVALID_SCHEMA` | invalid-request | The JSON Schema could not be compiled (Draft-07). The message names the problem. |
| `UNSUPPORTED_MODE` | invalid-request | No target here can run this call as asked (agent mode). Add one that can (claude, codex, gemini-cli, or agy with driver "acp"), or pass allowEdits where a target needs it; each target's reason says which. |
| `UNKNOWN_MODEL` | invalid-request | Use an alias from `gw.status().aliases` or `@<target-id>`. |
| `CONFIG_INVALID` | config | Fix the gateway config; the message names the field and file. |
| `NO_TARGETS` | config | No backend was found. Install a CLI (claude, codex, agy, gemini), set an API key, or pass `config.targets`. |
| `ADAPTER_MISSING` | config | A target names an adapter that is not registered. Pass it in `createGateway({ adapters })`. |
| `BUDGET_EXCEEDED` | budget | The call would exceed the budget. Raise `budget`, shorten the input, or choose a cheaper alias. |
| `CANCELLED` | cancelled | The caller's AbortSignal fired; the backend process tree was stopped. |
| `GATEWAY_CLOSED` | cancelled | `gw.close()` was called; create a new gateway to keep going. |
| `CONTEXT_OVERFLOW` | context-overflow | Pinned context alone exceeds the target's window. Unpin something, shrink a file, or use the `long-context` alias. |
| `STREAM_INTERRUPTED` | stream-interrupted | The backend failed after text was already streamed, so no failover was attempted. `partialText` has what arrived; retry the call. |
| `ALL_TARGETS_COOLING` | exhausted | Every target is cooling down or over budget. Wait until `retryAt`, or add another backend to the alias. |
| `ALL_TARGETS_FAILED` | exhausted | Every target was tried and none produced a valid answer. See `attempts` for each backend's reason. |
| `ALL_TARGETS_UNAVAILABLE` | exhausted | Every target needs sign-in or is missing. Run `npx cli-baton doctor`. |
| `SESSION_CORRUPT` | config | The session file could not be read. Delete it with `gw.sessions.delete(id)` or restore it from version control. |
| `MEMORY_CONFLICT` | config | The file is hand-written, so it was left alone. Use block mode (`--block`) to manage only a marked section, or delete the file. |
| `FORMAT_CHANGED` | other | This CLI version prints output cli-baton does not recognize (it was probably updated). cli-baton tried its fallback driver; update cli-baton, or pin a driver with `driver: "json"` on the target, and run `npx cli-baton doctor`. |
| `INTERNAL` | other | This looks like a bug in cli-baton. Please report it with the requestId. |
<!-- ERROR_CODES:END -->

## Server: `npx cli-baton serve [--port 4100] [--allow-agent]`

It listens on 127.0.0.1 only and requires `Authorization: Bearer <token>`. The token comes from
`CLI_BATON_TOKEN`, or is generated once into the shared state dir; `npx cli-baton token`
prints it. Requests with a browser `Origin` other than localhost are refused.

| route | |
| --- | --- |
| `GET /health` | no auth |
| `GET /v1/models` | aliases and `@targets` with readiness |
| `POST /v1/chat/completions` | OpenAI-compatible, `stream: true` for SSE. Extensions: `x_session_id`, `x_validate`, `x_timeout_ms`, `x_context`, `x_budget`, `x_cache`, `x_mode: "agent"` (needs `--allow-agent`), `x_cwd`. Responses carry `x_gateway` (target, attempts, handoff, cost, context trace summary). |
| `GET /status` | `gw.status()` |
| `GET /v1/sessions/<id>` | a session's turns, notes and handoffs |

Errors map to HTTP: invalid request 400, unknown model 404, budget 402, cancelled 499, all targets
cooling or unavailable 503 with `Retry-After`, all failed 502, timeout 504. The body is
`{ error: { message, code, class, hint, retry_at, attempts } }`.

The official OpenAI SDKs work by pointing `base_url` at `http://127.0.0.1:4100/v1`, with the token
as the API key. For Python there is also `clients/python` (stdlib only).

## CLI

```
npx cli-baton detect | status | doctor [--live] | quota [--cached] | serve | token
npx cli-baton memory status | memory render [--block] [--dry-run] [--tools claude,codex,gemini]
npx cli-baton sessions list | show <id> | handoff <id> | delete <id>
npx cli-baton sessions export <id> [--out file] [--strip-paths] | import <file> [--from claude|codex] [--id name] | validate <file>
npx cli-baton cooldowns clear [<target>]
```
