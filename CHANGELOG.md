# Changelog

All notable changes to the packages in this repo. Versions follow [semver](https://semver.org);
before 1.0, minor versions may change the API.

## 0.1.0 (unreleased)

First public version, extracted and refactored from a single-user prototype.

### cli-baton
- `createGateway()`: embedded library. Config from an object, a JSON/YAML file, or zero-config
  auto-detection of `claude`, `codex`, `agy`, `gemini` and API keys.
- `run` / `stream` / `status` / events. Aliases with failover, error classes with stable codes and
  fix hints, cooldowns until the provider's parsed reset time (shared machine-wide), budgets,
  in-memory cache, schema validation (Draft-07) and validation rules.
- 8 adapters: claude, codex, agy, gemini-cli, gemini-api, deepseek, openai-compatible, ollama.
  Adapter SDK (`defineAdapter`) and a conformance kit (`cli-baton/testing`).
- Process control: the whole tree is killed on timeout, abort and close (POSIX process groups,
  `taskkill /T` on Windows); npm `.cmd` shims are resolved on Windows.
- Portable sessions: a vendor-neutral transcript, native resume on the same backend, a structured
  handoff on a switch, pinned notes, pre-wall checkpoints.
- Context compiler with deterministic token estimates, pinned sources, compact variants,
  degradations and a trace.
- Unified project memory (`.clibaton/memory.md`), injected or rendered to CLAUDE.md, AGENTS.md
  and GEMINI.md without ever overwriting hand-written files.
- `cli-baton serve`: OpenAI-compatible, loopback only, bearer token, SSE streaming.
- Codex structured output: schemas are converted to OpenAI strict mode automatically.

### cli-baton-jobs
- The job runner as its own package over `cli-baton serve`: SQLite checkpoints, a supervisor that
  restarts crashed workers, quota-aware scheduling, playbooks.

### cli-baton-learn
- Routing that learns from ratings, per alias and slice, plugged in through the gateway's
  routing-policy hook. Exploration and weekly digests.

### Python client
- `clients/python`: stdlib-only client for the server.
