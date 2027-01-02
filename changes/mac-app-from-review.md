- **What a person's own Mac does and GitHub's machines don't, in the Mac app** (`mac/app/main.swift`,
  `scripts/install-app.sh`, `packages/core/app/app.js`, D-395). Agents installed through nvm, fnm, bun or pnpm are found:
  the app asks the person's shell as a terminal does, past a greeting, and gives up on one that hangs after 10
  seconds, off the main thread. A minimized or hidden window gets its page back, where it was, on any page of the
  bar. A failed update says why on Settings, with Install it again, and the old app opens again; the install line
  checks it can write to the folder first and quits the app with TERM, which the app takes as Quit. Copy a report is
  made in the background and says Copied once it is. An install from before the app, which can't serve the page,
  isn't used. Each is checked on GitHub's Mac machines.

## Decision
- **D-395 The Mac app asks the person's shell as a terminal does.** A login shell alone (`zsh -l`) skips `~/.zshrc`,
  where nvm, fnm, bun and pnpm put their folders, so those agents and the project's own `node` were missing. An
  interactive login shell reads it; its PATH is taken only from between two markers, so a greeting doesn't count, and
  after 10 seconds the app goes on with a login shell's PATH and the usual folders.
