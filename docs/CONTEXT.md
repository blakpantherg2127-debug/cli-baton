# Context design: sessions, handoffs, the compiler, memory

Every AI CLI keeps its own session: Claude Code has `--resume`, Codex has threads, agy has
conversations. That's fine until a backend stops answering, usually at a quota wall in the middle
of a task. The conversation is then locked inside the backend that just failed, and the next one
starts from nothing.

cli-baton moves ownership of the context out of the CLIs and into your project:

```
            ┌──────────── .clibaton/sessions/<id>.jsonl (the gateway's transcript) ────────────┐
 turn 1..n  │ user/assistant turns · native ids per backend · notes · handoffs · checkpoints    │
            └──────────────┬───────────────────────────────────────────┬────────────────────┘
       same backend as last turn                           different backend (failover, pin, alias)
       and it can resume natively                          or one that can't resume
                   │                                                    │
      send only the new turn + native id                 build a handoff → compile context → send
      (cheap, keeps the CLI's prompt cache)              (start a native session there for next time)
```

## Sessions

Sessions are stored in the open [cli-baton/session/1](spec/session-v1.md) format: NDJSON with a header line, ISO timestamps, `actor` on every assistant turn and `{ actor, id, kind }` native ids. Any tool can validate, read and continue them (`cli-baton/spec`). Older 0.1 files are upgraded on read.

`gw.run(model, input, { sessionId })` appends the user turn and the answer to an append-only JSONL
file. Each record is redacted before it is written. A torn last line (crash mid-write) is ignored
on load; a corrupt line anywhere else is reported as `SESSION_CORRUPT`.

With a `sessionId`, pass only the **new** user turn. The session holds the history.

**Native resume** (Claude `--session-id`/`--resume`, Codex `exec resume`) is used only when the
same backend answered the previous turn. If the session moved away and came back, that backend's
native session is missing the turns in between, so it is rehydrated like any other backend.

## Handoffs

A handoff is built from the transcript in two layers.

1. **Skeleton (deterministic, no model call).** It extracts:
   - **Goal:** an explicit `goal` note, or the first user sentence.
   - **Decisions:** user sentences with decision or correction cues ("we'll use", "decided",
     "actually", "scratch that"), plus assistant sentences only when they are concrete.
   - **Facts and constraints:** user constraints ("must", "never", "deadline") and any *concrete*
     sentence: numbers, versions, identifiers, paths, names. Generic assistant prose ("monitoring
     should be in place before the change") is deliberately left out.
   - **Done / Open / Next step / Key files.**
   - **Supersession:** a correction ("Actually, the target is Postgres 17") removes earlier items
     that share a topic anchor with it. Anchors are proper names, identifiers and content words.
     Correction cue words themselves ("actually", "scratch", "update") never count as anchors, so
     two unrelated corrections can't knock each other out. That was a real bug the eval caught.
   - **Notes** from `gw.sessions.note()` go in verbatim, are pinned, and are never superseded.
2. **Enrichment (optional).** A structured call (`HANDOFF_SCHEMA`) to a summarizer target. It can
   only *add* items to the skeleton; `mergeHandoff` never removes anything.

**Code map.** When the session is a coding task in a git repo, the handoff ends with a short code
map. It lists the files the session touched or named, most-touched first, each with its
top-level functions, classes and exports and their line numbers, read from the files at the current
commit (`src/code-map.js`). JavaScript/TypeScript, Python, Go and Rust get symbols from a few line
patterns, with no parser and no native dependency. Other files are listed by name. It holds no
file contents beyond those names. It takes at most 2% of the handoff budget (and never more than
800 tokens), and files that don't fit are counted ("and 4 more files"). It's off outside git and
when the session touched no files, and `--no-code-map` turns it off. On the eval's 30 sessions, the
handoff file grew from 559 to 599 tokens on average (+7.2%), and fact retention stayed at 97.9%,
98.3% and 97.9%.

**Pre-wall checkpoints.** After each session turn the gateway checks three signals:
- the backend's own near-limit signal (usage warnings on stderr, `x-ratelimit-remaining-*` headers);
- this provider's history: how many calls it usually takes to hit a wall, against usage since the
  last reset;
- whether the transcript is past 70% of the backend's context window.

If any fires, the *current* backend writes an enriched handoff while it still can. That's one extra
cheap call, rate-limited to once every `checkpoint_every_turns`. Checkpoints only improve quality:
because the gateway owns the transcript, a skeleton handoff can always be built after a wall, even
when no signal fired.

## The context compiler

Every request, for every target, is compiled from ranked sources:

| kind | default priority | notes |
| --- | --- | --- |
| `system`, `user` | 100, pinned | |
| `handoff` | 95 (sessions) | comes with **compact variants**: drop done/open, strip lead-ins, then drop the oldest facts |
| `memory` | 90 | from `.clibaton/memory.md` |
| `note` | 80 | session notes are pinned |
| `history` (recent turns) | 70 + up to 15 for recency | |
| `file` | 60 | `truncate-middle` keeps head and tail |
| `tool-result` | 50 | `head` |
| `code-map` | 90 | files the session touched or named, with their symbols; at most 2% of the budget |
| `handoff-earlier` | 45 | condensed older turns; the first thing cut |
| `history` (older turns) | 30 | `summary` degradation |

Budget = target context window − output reserve − safety margin (4%), capped by
`budget.inputTokens` and by what `budget.usd` can buy. Pinned sources are summed first; if they
don't fit, the call fails for that target with `CONTEXT_OVERFLOW` and per-source sizes, and the
gateway moves to the next target. The rest are admitted in score order, and a source that doesn't
fit tries each of its compact variants, then its allowed degradations, before it is dropped.
Output is assembled in a canonical order (system → memory → handoff → notes → files → tool results
→ history → user), so prompt prefixes stay stable for provider prompt caching.

`RunResult.trace` records every decision:

```json
{ "budget": 702, "used": 695, "kept": 5, "compacted": 1, "truncated": 0, "dropped": 13,
  "sources": [{ "id": "handoff", "kind": "handoff", "action": "compacted", "tokens": 284, "fromTokens": 325, "reason": "used a compact variant (~284) instead of ~325" }, …] }
```

**Token estimates** are deterministic and need no tokenizer. One pass over the text counts
character classes (word runs, long-word characters, punctuation, whitespace, newlines, CJK, other
non-ASCII), and per-family coefficients (`anthropic`, `openai`, `gemini`, `generic`) turn the
counts into tokens. The coefficients are set to overestimate slightly. For API backends that report
real prompt usage, a bounded per-target factor is learned. CLI usage is not used for this, because
it includes the CLI's own large system prompt. Compiling ~200k tokens from 40 sources takes well
under 50 ms (asserted in the test suite).

## Unified project memory

`.clibaton/memory.md` is the single source. Parts that apply to one tool only are marked:

```markdown
Use pnpm, never npm.
<!-- only: claude -->
Claude: prefer small commits.
<!-- end -->
```

- **Inject (automatic when the file exists):** the common part becomes a `memory` source on every
  call. No files are written.
- **Render (opt-in):** `npx cli-baton memory render` writes CLAUDE.md, AGENTS.md and GEMINI.md.
  A file is written only if it is missing or carries the generated header. **A hand-written file is
  never overwritten**; it is reported as `MEMORY_CONFLICT`. With `--block`, the gateway manages
  only a marked block inside it and leaves the rest byte-for-byte. `memory status` shows drift.

## How well handoffs work: the eval

`packages/core/eval` holds 30 scripted multi-turn tasks (10 domains × 3 variants: database
migration, CSV importer, API design, mobile release, data pipeline, auth redesign, cost cutting, ML
training, docs rewrite, offsite planning). Each has 8 key facts, some later superseded, and one
probe question per fact. The transcript is loaded as a session that last ran on another backend.
The probes are then asked on a backend that never saw it, through rehydration under a tight input
budget (a fraction of the full transcript). The baseline is the same probes with the full
transcript.

| run | budget | retention vs baseline |
| --- | --- | --- |
| offline (CI): does the rehydrated prompt still contain each *current* fact? | 25% / 35% / 50% | **94.6% / 94.6% / 95.8%** |
| live, real `codex` answering the probes, 10 tasks | 35% | **93.1%** (67 of 72 baseline-correct probes) |

Target: ≥ 90%. The offline eval runs in CI (`npm run eval`). The live one costs quota and is run
by hand (`npm run eval:live -w cli-baton`).

**Precision.** `npm run eval` also scores what the handoff lists under Decisions and Facts on six
long sessions written in Claude Code and Codex log shapes (one compacted), every sentence labelled
real, noise or stale before the extractor was changed (`eval/precision`). Noise is what real long
sessions put there: markdown table rows, status lines ("All seven PRs are waiting on CI"), the
agent's narration, the user's requests repeated as facts, quoted lists from a compaction summary.
Precision went from 38.3% (54 of 141) to 98.2% (54 of 55) with D-162, keeping 59 of 62 real items,
and no item is cut in the middle of a word. Target: ≥ 90%.

Known limits: the extractor is heuristic and tuned on English. The scripted tasks state facts more
cleanly than real conversations do. The live run uses one backend family. Use
`gw.sessions.note()` for facts that must never be lost; pinned notes don't depend on extraction.
