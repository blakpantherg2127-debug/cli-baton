- **Measure a hand-over on your own sessions, and share only numbers** (`scripts/measure-hand-over.mjs`, D-351):
  read only, it goes through the relays cli-baton ran and the newest Claude Code and Codex sessions where they
  are, and prints per session the turns, the tokens of each part of the hand-over (the structured part, the
  workspace, the code map, the condensed older turns, the raw turns, the diff, the total), how much of the raw
  turns the structured part already says, and for a relay the tokens the real hand-over sent and how much of its
  diff is in files the next agent opened, edited or named. `--shape` prints what OpenCode, Pi, Gemini CLI and
  Antigravity keep on disk: kinds of files, folder patterns, key names, types, sizes and database columns, with
  every value left out. A test feeds both made-up secrets and fails on any that come out.
  `--shape` joins the same table of one kind of database into one line, with how many databases and their rows
  (found for real: one block per database, 4,162 lines).

## Decision
- **D-351 Measurements of real sessions are taken where the sessions are, and only numbers and the agents' own
  field names leave the computer.** Folder and file names an agent didn't choose read `<dir>` and `<file>`; a
  key that isn't a field name, or belongs to a map from names to things, reads `<key>`.
