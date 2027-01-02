- **A first-time user on a Mac is checked on GitHub's Mac machines** (`scripts/mac-first-time.sh`,
  `scripts/first-hand-over.mjs`, `.github/workflows/mac.yml`, D-380). On Apple silicon and Intel, the README's
  install line as a newcomer meets it: without Node, without git and before Apple's command line tools it
  says what to do and changes nothing. Then, in a home named "Zoë Ann", with no Homebrew and a global npm
  folder the user can't write to, it installs, and setup, doctor, a first hand-over with stand-in agents,
  upgrade and uninstall work, and uninstalling leaves the project alone.

## Decision
- **D-380 A Mac is checked as a newcomer meets it, on GitHub's Mac machines.** The install line already
  ran on `macos-latest`, but only with Homebrew and the runner's own writable npm folder, and it never
  handed a task over. `scripts/first-hand-over.mjs` is the first hand-over on the command line (Claude Code
  stopped at its limit, `relay --pickup`, the branch, `back`), with stand-in agents, so it runs on any
  system. The Mac job runs only when what it checks changes, on main and by hand, because Mac machines are
  scarce. It checks GitHub's Mac machines, not a Mac a person set up: a real clean Mac has no Node at all,
  and `/usr/bin/git` there only offers Apple's tools, which is why those two cases are played here.
