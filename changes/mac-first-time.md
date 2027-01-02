- **A first-time user on a Mac is checked on GitHub's Mac machines** (`scripts/mac-first-time.sh`,
  `scripts/first-hand-over.mjs`, `.github/workflows/mac.yml`, D-380). On Apple silicon and Intel, the README's
  install line as a newcomer meets it: without Node, without git and before Apple's command line tools it
  says what to do and changes nothing. Then, in a home named "Zoë Ann", with no Homebrew and a global npm
  folder the user can't write to, it installs, and setup, doctor, a first hand-over with stand-in agents,
  upgrade and uninstall work, and uninstalling leaves the project alone.
- **A hand-over finds the session on a Mac when Claude Code wrote the folder another way** (`src/locate.js`,
  `test/short-paths.test.js`, D-385). Found by the check above on GitHub's Mac machines: with a folder named
  "Café", `relay --pickup` said no session was found when Claude Code's log wrote the accent composed and the
  folder had it decomposed (or the other way round), and when the log wrote the folder through `/var` and
  cli-baton ran in `/private/var`, which is the same folder. On a Mac, every spelling is now tried, and a Codex
  session's folder is compared without case and however its accents are written.

## Decision
- **D-380 A Mac is checked as a newcomer meets it, on GitHub's Mac machines.** The install line already
  ran on `macos-latest`, but only with Homebrew and the runner's own writable npm folder, and it never
  handed a task over. `scripts/first-hand-over.mjs` is the first hand-over on the command line (Claude Code
  stopped at its limit, `relay --pickup`, the branch, `back`), with stand-in agents, so it runs on any
  system. The Mac job runs only when what it checks changes, on main and by hand, because Mac machines are
  scarce. It checks GitHub's Mac machines, not a Mac a person set up: a real clean Mac has no Node at all,
  and `/usr/bin/git` there only offers Apple's tools, which is why those two cases are played here.
- **D-385 On a Mac, one folder has several spellings.** A Mac's disk takes "é" and "e" followed by its accent
  for the same name, doesn't tell case apart by default, and `/var`, `/tmp` and `/etc` are links into
  `/private`. Claude Code names its log folder after the spelling its process had, with every other character
  as "-", so the two accent forms give folder names of different lengths. `pathSpellings` adds the other
  forms on a Mac only; on Linux they are different folders.
