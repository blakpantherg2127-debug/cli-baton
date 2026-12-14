# cli-baton

One call surface for the AI CLIs and APIs you already have (`claude`, `codex`, `agy`, `gemini`,
the Gemini API, DeepSeek, any OpenAI-compatible endpoint, Ollama), with:

- **failover that understands quota walls**: "resets 5:10am", "try again at 4:42 AM" and
  "Resets in 163h20m53s" are parsed, and the backend sits out until exactly then, for every process
  on the machine;
- **portable sessions**: the gateway owns the transcript, so when Claude hits its limit mid-task
  the next turn continues on Codex with a structured handoff instead of a blank slate;
- **a context compiler** that fits every request to each backend's window and your budget, never
  drops pinned items, and tells you what it kept and cut;
- **correct process handling**: prompts on stdin, output caps, and the whole process tree killed on
  timeout or abort, on Windows, macOS and Linux.

It's a library first (`createGateway()` runs in your process, no server needed), with an optional
OpenAI-compatible local server and a Python client.

> **Your accounts, your terms.** cli-baton runs on your machine with your own CLI logins and API
> keys. It is not a hosted service, it does not rotate accounts, and it respects every limit it
> sees. You are responsible for using each provider within its terms of service.

## 5-minute quickstart

Requires Node 22+ and at least one of: `claude` (Claude Code), `codex`, `agy`, `gemini` signed in,
or an API key (`GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `OPENAI_API_KEY` + `OPENAI_MODEL`), or a local
Ollama.

```bash
npm install cli-baton
```

```bash
npx cli-baton detect
```

`detect` lists what it found and the aliases it built (`best`, `fast`, `cheap`, `code`,
`long-context`). Then:

```js
// quickstart.mjs
import { createGateway } from "cli-baton";

const gw = await createGateway();            // auto-detects installed CLIs and API keys

// One call, structured and validated, with failover across backends.
const r = await gw.run("fast", "Name three prime numbers.", {
  schema: { type: "object", required: ["primes"], properties: { primes: { type: "array", items: { type: "integer" } } } }
});
console.log(r.data.primes, "via", r.target);

// A session that survives backend switches.
await gw.run("best", "We're migrating to Postgres 17; the deadline is March 3.", { sessionId: "migration" });
const next = await gw.run("best", "What's the deadline again?", { sessionId: "migration" });
console.log(next.text, next.handoff ? `(continued from ${next.handoff.from})` : "");

await gw.close();
```

```bash
node quickstart.mjs
```

Sessions and project memory live in `.clibaton/` in your project; add it to `.gitignore`.

If every backend is cooling down you get a `GatewayError` with `code: "ALL_TARGETS_COOLING"`, the
earliest `retryAt`, and a `hint`. Every error has a class, a code and a hint.

## What you get

| | |
| --- | --- |
| `gw.run(model, input, opts)` | `model` is an alias (`"best"`) or a pinned target (`"@codex"`). `opts`: `schema`, `validate`, `sessionId`, `context`, `budget`, `mode`, `signal`, `timeoutMs`, `tags` |
| `gw.stream(...)` | text deltas; failover only before the first delta |
| `gw.status()` | every target's state (ready / cooling until … / unavailable / over-budget) |
| `gw.on(event, fn)` | `attempt`, `cooldown`, `handoff`, `checkpoint`, `result`, `error` (redacted) |
| `gw.sessions` | `get`, `list`, `note` (pinned facts), `handoff`, `delete` |
| `gw.memory` | one `.clibaton/memory.md` → injected, or rendered to CLAUDE.md / AGENTS.md / GEMINI.md |
| `npx cli-baton serve` | OpenAI-compatible server on 127.0.0.1 with a bearer token |
| `npx cli-baton mcp` | MCP server, so Claude Code, Codex or Gemini CLI can delegate to another model or continue a session elsewhere |

Packages in this repo:

| Package | |
| --- | --- |
| [`cli-baton`](packages/core) | the library, adapters, server, CLI, testing kit |
| [`cli-baton-jobs`](packages/jobs) | crash-proof batch jobs: checkpoints, supervisor, quota-aware scheduling, playbooks |
| [`cli-baton-learn`](packages/learn) | routing that learns from your ratings, per alias and slice |
| [`clients/python`](clients/python) | stdlib-only Python client for the server |

## Docs

- [API reference](docs/API.md)
- [Use it from Claude Code, Codex and Gemini CLI (MCP)](docs/MCP.md)
- [Writing an adapter](docs/ADAPTERS.md) (and the conformance kit)
- [Context design: sessions, handoffs, the compiler, memory](docs/CONTEXT.md)
- [Session format spec (cli-baton/session/1)](docs/spec/session-v1.md): an open, versioned NDJSON format with a JSON Schema and conformance examples, so other tools can read and continue sessions
- [HandoffBench results](docs/bench/RESULTS.md): does a coding task still get finished when the agent changes mid-task? Method, results and limits
- [Coding handoff demo](examples/coding-handoff): a real refactor started on Claude and finished on Codex
- [Beta testers](docs/BETA.md) · [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Design](docs/DESIGN.md) · [Decisions](docs/DECISIONS.md)
- [Examples](packages/core/examples)

## Status

Pre-1.0. Verified against real `claude`, `codex` and `agy` CLIs on Windows; macOS and Linux are
covered by CI with scripted fakes. The `gemini` CLI and Ollama adapters are verified against fakes
only so far. See [CHANGELOG](CHANGELOG.md).

## License

[MIT](LICENSE)
