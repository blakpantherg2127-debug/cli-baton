# cli-baton in your own code

The parts cli-baton is built from, for people who write their own tools. You don't need any of this to use the
`cli-baton` command. Experimental: it is tested, but may change before 1.0. All of it is in the
[API reference](API.md).

`createGateway()` runs in your process, with no server. cli-baton isn't on npm yet, so add it from a clone of this
repository:

```bash
npm install <your clone>/packages/core
```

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

What the library handles for you:

- **Failover that understands quota walls.** It parses "resets 5:10am" and "Resets in 163h20m",
  and the backend sits out until exactly then, for every process on the machine.
- **Portable sessions** in an [open format](spec/session-v1.md), so other tools can read and
  continue them too.
- **A context compiler** that fits each request to each backend's window and your budget, never
  drops pinned items, and tells you what it kept.
- **Correct process handling.** Prompts go on stdin, output is capped, and the whole process tree
  is killed on timeout or abort, on Windows, macOS and Linux.

Sessions and project memory live in `.clibaton/` in your project; add it to `.gitignore`. Every
error has a class, a code and a fix hint; `cli-baton doctor` checks your setup.

## At a glance

| | |
| --- | --- |
| `gw.run(model, input, opts)` | `model` is an alias (`"best"`) or a pinned target (`"@codex"`). `opts`: `schema`, `validate`, `sessionId`, `context`, `budget`, `mode`, `signal`, `timeoutMs`, `tags` |
| `gw.stream(...)` | text deltas; failover only before the first delta |
| `gw.status()` | every target's state (ready / cooling until … / unavailable / over-budget) |
| `gw.on(event, fn)` | `attempt`, `cooldown`, `handoff`, `checkpoint`, `result`, `error` (redacted) |
| `gw.sessions` | `get`, `list`, `note` (pinned facts), `handoff`, `delete` |
| `gw.memory` | one `.clibaton/memory.md` → injected, or rendered to CLAUDE.md / AGENTS.md / GEMINI.md |
| `cli-baton serve` | OpenAI-compatible server on 127.0.0.1 with a bearer token |
| `cli-baton mcp` | MCP server, so Claude Code, Codex or Gemini CLI can delegate to another model or continue a session elsewhere |

Packages in this repo:

| Package | |
| --- | --- |
| [`cli-baton`](../packages/core) | the library, adapters, server, CLI, testing kit |
| [`cli-baton-jobs`](../packages/jobs) | crash-proof batch jobs: checkpoints, supervisor, quota-aware scheduling, playbooks |
| [`cli-baton-learn`](../packages/learn) | routing that learns from your ratings, per alias and slice |
| [`clients/python`](../clients/python) | stdlib-only Python client for the server |
