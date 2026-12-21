# Overnight run, 2026-12-21

Everything was built in the cloud, with the fake CLIs and stand-ins. Nothing was published,
tagged or announced, and no real Claude Code, Codex, agy or Gemini ran.

## Merged (squash, after every CI job passed)

- #165 Auto permissions by default (D-184)
- #163 The dashboard on a phone: `--tailscale`, `--lan`, pairing (D-186)
- #164 Relay events: the log, `events`, `baton_events`, webhooks (D-187)
- #167 Create PR for done work: `relay --open-pr` and a dashboard button (D-185)
- #168 Auto mode falls back to safe on a CLI too old for it (D-188)
- #170 The dashboard fits a phone (D-190)
- #171 Relay events on the dashboard: Recent and each running relay's last 3 (D-189)
- #174 `events --follow` reads the log only when it changes
- #177 Resuming a relay you dismissed shows it again (a real bug, found by reading relay.js)
- #172 `cli-baton report`: what happened overnight (D-191)
- #176 `events --test-webhook`, and the signature check in Python
- #179 Tests for the least-covered files (HTTP streams, DeepSeek, npm shims)

## Open, and why

- #173 README pass and a test of every command it shows. A Windows job failed in the strays
  test (`relay.test.js`), which the diff doesn't touch; it is being re-run once.
- #178 `npm test` uses a state folder of its own. Its macOS job was cancelled (runner capacity);
  it is being re-run once. Every other job passed.
- This file's PR. I merge these when their CI is green.
- Each merge into main conflicted with the next PR's CHANGELOG and DECISIONS lines, so most PRs
  needed main merged in and a second CI run. GitHub's macOS runners queued for long stretches.

## Needs you

- `report` now means the overnight summary; the bug-report bundle moved to `cli-baton
  bug-report` (`report --save` and `report --session` still make it). Say if you'd rather keep
  `report` for the bundle and use another name.
- #178 changes `npm test` to run through `scripts/run-tests.mjs`. On macOS it sets `HOME` to a
  temp folder for the run. Its first macOS run failed once in `acp-sessions.test.js` ("agy acp
  exited (code -2)"). After I made the runner create that folder first, macOS passed, so I
  can't be sure whether it was the change or a flake.
- `httpError` counts any 429 that says "limit reached" as `QUOTA_LIMIT`, so OpenAI's per-minute
  "Rate limit reached" is a quota wall, not `RATE_LIMITED`. Left as is; worth a decision.
- No TODO or FIXME is left in `packages/core/src`: the ones there are the detectors' own patterns.

## Tested on fakes only: please check on your Windows machine with real CLIs

1. Auto mode on an older Claude Code or Codex (D-188): `cli-baton doctor` should say
   "auto → safe: CLI too old" for it, and a relay's first lines should say so once.
2. Create PR (D-185): on a done relay that ran without `--pr`, press **Create PR** on the
   dashboard, or run `cli-baton relay --open-pr --id <id>`. Check the draft PR's body, and that
   the page then shows its link. No real `gh` ran here.
3. The phone page (D-190, D-189): open the dashboard on your phone. Tables should be stacked
   rows with no sideways scrolling, and Recent should list the night's events.
4. `cli-baton report` (D-191): run it in the morning after real relays.
5. A real webhook: `cli-baton events --webhook <url>`, then `--test-webhook <url>`. The Node and
   Python receivers in TROUBLESHOOTING should say "signature ok".
6. `npm test` on Windows once #178 is in: your own `%LOCALAPPDATA%\cli-baton\events.jsonl`
   shouldn't change.
