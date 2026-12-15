# Testing cli-baton (private beta)

Thanks for helping. cli-baton is a session layer for AI agents: one call surface over the CLIs and
APIs you already use (Claude Code, Codex, agy, Gemini CLI, …). It handles quota-aware failover, and
sessions survive a switch from one tool to another. It runs **only on your machine, with your own
logins and keys**. Nothing is hosted, and nothing is sent to the maintainers unless you post it.

## Install (about 5 minutes)

You need Node 22 or newer and at least one signed-in CLI (`claude`, `codex` or `agy`; `gemini` with a GEMINI_API_KEY) or
an API key.

```bash
git clone https://github.com/blakpantherg2127-debug/cli-baton.git
```

```bash
cd cli-baton
```

```bash
npm ci
```

```bash
node packages/core/bin/cli-baton.js doctor
```

`doctor` shows which CLIs it found, their versions, and what each version supports. Alias it if
you like: `alias cli-baton="node $PWD/packages/core/bin/cli-baton.js"` (macOS/Linux), or call it by
path on Windows.

## Things to try (pick any)

1. **Quota view:** `cli-baton quota` in the terminal, or `cli-baton quota --serve` for a local page.
2. **Failover:** in a script, `createGateway()` then `gw.run("best", "…")`. When a backend hits
   its limit, the next one answers.
3. **A session that survives a switch:** run a few turns with `sessionId: "x"` pinned to one target
   (`"@claude-sonnet"`), then continue on another (`"@codex"`). Does the second tool know what
   the first one learned?
4. **From your agent CLI (MCP):** add `cli-baton mcp` to Claude Code, Codex or Gemini CLI
   ([MCP.md](MCP.md)) and ask it to "call baton_status" or "ask Codex for a second opinion with
   baton_run".
5. **Coding handoff:** `examples/coding-handoff/run.mjs` runs a real 5-step refactor that starts on
   Claude and finishes on Codex. It uses a throwaway copy of a small public repo.
6. **Queue:** `cli-baton queue add "…" --model @codex`, then `cli-baton queue run --wait`. The job
   waits for the official reset instead of failing.

**Cost:** everything uses your own subscription quota or API credit. The steps above are small,
but `cli-baton quota` shows what's left.

## Reporting

- **Bugs:** open an issue with the **Bug report** template. Include the error code and hint (every
  error has them). Optionally attach `cli-baton report --save`, a redacted bundle with versions,
  CLI support and target states. It's printed in full before it's saved, and it's never sent
  anywhere. Read it before attaching.
- **How it went:** the **Beta feedback** template takes 2 minutes.
- **Security issues:** report them privately through GitHub security advisories.

## What to know

- **Pre-1.0:** APIs may still change between versions.
- **Terms:** you're responsible for using each provider within its terms. cli-baton respects every
  limit it sees: it never rotates accounts or spends reset credits.
- **Permissions:** the CLIs keep their own permission settings, and cli-baton never adds
  permission or sandbox-bypass flags. Agent mode edits files only where your own CLI config
  allows it.
