- **The Mac app's Settings: open at login, updates and uninstall** (`mac/app/main.swift`, `mac/build.sh`,
  `scripts/install-app.sh`, `scripts/mac-app-settings.sh`, D-387). "Open at login" writes a LaunchAgent that
  opens the app in the menu bar when you log in. "Check for updates" offers only a newer version of this
  project's own release that carries the app for this kind of Mac with its checksum; installing it runs the
  install line's own script, bundled in the app, and waits while a task is still running. "Uninstall…" asks,
  then takes the app and everything it added away, and leaves projects alone. Opening the app a second time
  brings the first one's window up. Copy a report isn't in the Mac app yet, so its button is left out there.
  An update from the install line keeps the old app until a task started from it has ended.

## Decision
- **D-387 The Mac app updates and uninstalls with the install line's script, not with code of its own.** The
  Windows app has its own updater in C#. On a Mac the install line already downloads, checks and replaces the
  app (D-384), so the app only decides whether to offer a release (the same rules as Windows, D-346: a newer
  plain version, this repository's own release of that version, this kind of Mac's file with its checksum) and
  then runs that script apart from itself, so it carries on after the script quits the app. Open at login is a
  LaunchAgent that is not loaded when it is written, because loading it would open a second copy at once;
  macOS reads it at the next login.

- **A Mac without Apple's command line tools no longer opens Apple's install window at every git call**
  (`src/mac-git.js`, D-393). When git would be `/usr/bin/git` and `xcode-select -p` says the tools aren't there,
  cli-baton puts a `git` of its own first on the PATH for itself and what it starts: it opens nothing, says what to
  do, and counts as no git. The Mac app offers Install Git, which asks macOS for its tools, beside the link.

## Decision
- **D-393 One guard for every git call, not one per caller.** cli-baton starts git from two dozen places, directly
  and through agents. A stand-in `git` first on the PATH, only on a Mac whose git is Apple's stand-in without the
  tools, covers them all, and is gone once the tools are installed.
- **Projects in Documents, on the Desktop or in iCloud Drive** (`mac/app/Info.plist`, `src/app-view.js`, D-394). macOS's
  question now says why cli-baton asks. When someone said no, the page says macOS keeps cli-baton out of that folder,
  and where to change it, instead of "Another program is using one of cli-baton's files".
- **D-394 macOS's folder question is answered in its own words.** While the app is signed ad hoc, macOS may ask again
  after each update; that goes with a Developer ID (docs/RELEASING.md), not with more code.
