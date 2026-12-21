# Using cli-baton from Claude Code, Codex and Gemini CLI (MCP)

`cli-baton mcp` is an MCP server on stdio. Add it to your agent CLI, and that agent can:

- **ask another model** (`baton_run`): "get a second opinion from Codex", "have the cheap model draft this";
- **continue a session elsewhere** (`baton_handoff`): when one backend hits its limit, the session
  continues on another with a structured handoff;
- **see what's available** (`baton_status`, `baton_quota`): which backends are ready, and when each
  subscription resets;
- **pin facts and export sessions** (`baton_sessions`);
- **follow relays** (`baton_events`): what relays did since the last look, as events with a cursor.

All calls run on **your own** CLIs, logins and keys, with failover and quota-aware cooldowns. The
server is **read-only by default**: the called CLIs run without tools in a neutral folder.
`cli-baton mcp --allow-agent` adds `mode: "agent"`, where the called CLI works in a folder with its
**own** permission settings. cli-baton never adds permissions.

## Tools

| Tool | Arguments | Returns |
| --- | --- | --- |
| `baton_run` | `model` (alias like `best`, or `@target`), `prompt`, optional `sessionId`, `schema`, `timeoutMs` | the answer, `data` (validated JSON when `schema` is given), the target that answered, every attempt |
| `baton_handoff` | `sessionId`, optional `to` + `prompt` | with a prompt: continues the session on `to`; without: the handoff that target would get |
| `baton_pickup` | optional `from` (`claude` or `codex`), `cwd`, `fresh` | the latest Claude Code or Codex session for the folder, imported, with its handoff, so the agent you're in can continue the work itself. Ask: "continue where Claude left off" |
| `baton_sessions` | `action`: `list`, `get`, `note` (`kind` + `text`), `export` | sessions, a session summary, or a `cli-baton/session/1` file |
| `baton_status` | (none) | every target's state (ready / cooling until … / unavailable) and the aliases |
| `baton_quota` | optional `refresh` | usage, reset and blocking window per provider from official signals |
| `baton_events` | optional `since` (the last answer's cursor), `limit` | relay events since the cursor (started, each turn, switched agent, needs you, done) and the next cursor; read-only |

Errors come back as tool results with `isError: true`, the error code, and a fix hint.

## Claude Code

```bash
claude mcp add baton -- npx -y cli-baton mcp
```

Or per project in `.mcp.json`:

```json
{ "mcpServers": { "baton": { "command": "npx", "args": ["-y", "cli-baton", "mcp"] } } }
```

For one run without changing any config:

```bash
claude -p "Call baton_status" --mcp-config baton.json --allowedTools "mcp__baton__baton_status"
```

## Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.baton]
command = "npx"
args = ["-y", "cli-baton", "mcp"]
```

For one run without changing any config:

```bash
codex exec -c 'mcp_servers.baton.command="npx"' -c 'mcp_servers.baton.args=["-y","cli-baton","mcp"]' "Call baton_status"
```

## Gemini CLI

`~/.gemini/settings.json` (or `.gemini/settings.json` in a project):

```json
{ "mcpServers": { "baton": { "command": "npx", "args": ["-y", "cli-baton", "mcp"] } } }
```

In interactive Gemini CLI you approve each tool call. For headless runs (`gemini -p`), either
approve the server with `"trust": true` on its entry (only if you're comfortable with Gemini calling
cli-baton's tools without asking), or keep the default and run interactively.

Notes from testing on 0.73.0:
- **Sign-in:** Google has ended Gemini CLI sign-in for individual accounts. Use a `GEMINI_API_KEY`,
  and select "Use Gemini API Key" under `/auth`, because a saved Google sign-in takes priority over
  the key.
- **Folder trust:** headless runs refuse untrusted folders. Trust your project once by running
  `gemini` there.

## Verification status

| Host | Status |
| --- | --- |
| MCP Inspector (official, 2.18.0) | ✅ `tools/list` and `tools/call` run in CI on every push |
| Claude Code 2.1.319 | ✅ verified for real: connected, `baton_status`, and a nested `baton_run` to `@claude-haiku` answered "42" |
| Codex 0.162.1 | ✅ verified for real, loaded with per-run `-c mcp_servers.baton.*` overrides. Codex called `baton_status` and reported the ready targets. In a repo where a real Claude Code session had done half a refactor, Codex called `baton_pickup` and correctly summarized the task and what Claude had finished |
| Gemini CLI 0.73.0 | ✅ verified for real with API-key auth, headless (`gemini -p`) in a repo where a real Claude Code session had done a refactor. Gemini called `baton_pickup` (1 call, success, no other tools) and correctly reported the task and what Claude finished |

## Notes

- Don't point an agent at an alias that routes back to the same subscription it's running on if
  you want to save quota. Use `@target` to pick exactly which backend answers.
- `sessionId`s are shared with the library and the HTTP server: a session started from Claude Code
  can be continued from a script, and the other way around.
