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
