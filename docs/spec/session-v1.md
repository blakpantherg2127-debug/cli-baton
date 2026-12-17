# Agent session format, version 1

Spec id: `cli-baton/session/1` · Status: draft for 1.0 · JSON Schema:
[session-v1.schema.json](session-v1.schema.json)

A **session** is the work of one task across any number of AI tools, models and accounts: what
was said, what was decided, what the workspace looked like, and which tool-native sessions hold the
same conversation. The format is meant to be written by one tool and continued by another. It is
plain NDJSON, so any language can read and write it with no library.

## 1. Container

- UTF-8 text, one JSON object per line (NDJSON), `\n` line endings (readers must also accept `\r\n`).
- The **first line is the header** (`type: "session"`).
- The file is **append-only**. Writers add lines and never rewrite earlier ones.
- A **torn last line** (a crash mid-write) is ignored by readers. A malformed line elsewhere is an error.
- Suggested file name: `<session id>.jsonl`. Suggested media type: `application/x-ndjson`.

## 2. Common rules

| Rule | |
| --- | --- |
| `type` | required on every record; a string |
| `ts` | required on every record except the header; ISO-8601 date-time with a timezone (`2026-12-11T23:41:12.034Z`) |
| Unknown fields | must be **preserved** by tools that rewrite or convert a session, and **ignored** by readers that don't understand them |
| Unknown record types | readers ignore them; converters preserve them. Vendor- or tool-specific records use the `x-` prefix (`x-mytool-trace`) |
| Paths | inside a repository, paths are relative to the repository root, with `/` separators |
| Secrets | writers **must redact** secrets (API keys, tokens, passwords, sign-in links) before writing |
| Ordering | records are in the order they happened; readers must not reorder them |

## 3. Records

### `session` (header, exactly one, first line)
| field | | |
| --- | --- | --- |
| `spec` | required | `"cli-baton/session/1"` |
| `id` | required | 1–128 of `A–Z a–z 0–9 . _ -` |
| `created` | required | ISO-8601 |
| `producer` | optional | `{ name, version }` of the tool that created the file |
| `title`, `mode` (`"completion"`/`"agent"`), `cwd` | optional | `cwd` is informational; exporters may strip it |

### `turn`: one message
| field | | |
| --- | --- | --- |
| `role` | required | `user`, `assistant`, `system` or `tool` |
| `text` | required | the message text (tool output summarized for `tool`) |
| `actor` | optional (recommended for `assistant`) | `{ tool, target?, model? }`: who produced it, e.g. `{ "tool": "claude", "target": "claude-haiku", "model": "claude-haiku-5-5" }` |
| `tokens` | optional | estimated or reported token count |

### `native`: a tool's own session id for this conversation
`actor: { tool, target? }`, `id` (the tool's session/thread/conversation id), and `kind`
(`session`, `thread`, `conversation` or `other`). The latest `native` record per target wins. A tool
may resume natively only if it produced the most recent `assistant` turn; otherwise the
conversation moved on without it, and it must be **rehydrated** from the records.

### `note`: an explicit fact that must survive every handoff
`kind` (`goal`, `decision`, `fact`, `done`, `open`, `next`, `file`), `text`, `pinned` (default
true). Pinned notes are carried verbatim into every handoff.

### `handoff`: the session moved to another tool
`from`, `to` (targets or tool names), `source` (`skeleton`, `model`, `checkpoint`, `import`),
optional `sections` (see §4) and `tokens`.

### `checkpoint`: a handoff written ahead of time
`target`, `reason` (for example "5h window at 96%"), `sections` (§4), `turns` (number of turns
when written). It's written by the tool that still has the context, before a limit stops it.

### `workspace`: state of the files the agent is working on
All fields optional: `branch`, `head` (commit id), `root` (an opaque repository identity, not a
path), `diffStat`, `changedFiles: [{ path, status }]` (status as in `git status --porcelain`),
`diff` (bounded unified diff), `tests: { command, exitCode?, passed, failed, summary, failures: [{ name,
message }] }` (`exitCode` is the verify command's own exit code; 0 means it passed. Optional `incomplete` names why the command didn't finish, such as `OUTPUT_TOO_LARGE` or `TIMEOUT`; such a result is never a pass. Optional `runId` is the id the caller gave this verify run, so a result can be told apart from an earlier one), `todos: [{ text, status }]` (`pending`, `in_progress`, `completed`), `commands: [{
command, exitCode, durationMs }]`.

### `command`: a command the agent ran
`command`, optional `exitCode`, `durationMs`, `output` (a summary, redacted).

### `quota`: a usage snapshot from an official signal
`provider`, `source`, `allowed` (`true`/`false`/`null`), `windows: [{ name, usedPercent,
resetsAt }]` (`resetsAt` in ISO-8601).

## 4. Handoff sections

The structure a tool should read first when it continues a session:

| key | type | meaning |
| --- | --- | --- |
| `goal` | string | what the session is trying to achieve |
| `decisions` | string[] | decisions, later items override earlier ones |
| `facts` | string[] | constraints, names, numbers, versions |
| `done` | string[] | completed work |
| `open` | string[] | open questions or blockers |
| `next` | string | the next step |
| `files` | string[] | key files (repository-relative) |
| `summary` | string | optional prose summary |

## 5. Continuing a session in another tool

1. Read the header and all records. Skip unknown ones.
2. If the most recent `assistant` turn came from you and you have a `native` id, resume natively and
   send only the new user turn.
3. Otherwise build context in this order: pinned notes → the latest `checkpoint` or `handoff`
   sections → the latest `workspace` → recent turns verbatim → older turns condensed. Fit it to
   your context window, and drop old turns before notes or sections.
4. Append your turns, a `handoff` record when you took over, and your own `native` id.

## 6. Versioning

The spec id is versioned (`cli-baton/session/1`). Additive changes (new optional fields, new record
types) keep version 1. Removing or redefining a field means version 2, and readers must refuse a
major version they don't know. cli-baton reads and upgrades its own 0.1 files (numeric `ts`,
`target` on turns, `{ target, nativeId }` natives).

## 7. Conformance

`cli-baton/spec` ships the JSON Schema, a validator (`validateSession`), and valid and invalid
example files. A conforming **writer** produces files the validator accepts with no errors. A
conforming **reader** accepts every file in `examples/valid/`, rejects every file in
`examples/invalid/`, and round-trips unknown fields and `x-` records unchanged.

## 8. Importing from tools

`cli-baton session import --from claude|codex <file>` converts a tool's own local session log into
this format (turns, native id, commands, todos, quota). It runs only on explicit command, on files
the user points at.
