- **Where the real Claude and Codex apps for Mac keep their command-line programs, looked at on GitHub's Mac
  machines** (`scripts/mac-agent-apps.sh`, `mac/agent-apps.json`, D-381). Both apps, downloaded from their makers'
  sites at pinned versions with checksums, are only looked into: nothing signs in, and only a program named
  exactly `claude` or `codex` is started, with `--version`. The Codex app (26.623, Apple silicon) carries
  `Contents/Resources/codex` (codex-cli 0.142.5), which cli-baton already finds. The Claude app (20.12914) carries
  none: cli-baton looks for the one it downloads for Claude Code, which can't be tried without signing in.

## Decision
- **D-381 The agent apps are looked into, never used.** A helper inside Claude's app started when it was asked for
  its version, so only exact names are asked now. app-copies.js needed no change: the places it looks in are the
  ones found, and the one that needs a sign-in is said to be untried in the quickstart.
