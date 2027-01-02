- **Two ways to get the Mac app** (`scripts/install-app.sh`, `mac/package.sh`, `scripts/mac-install-check.sh`,
  `docs/RELEASING.md`, D-384). An install line for the terminal, which downloads the app for this kind of Mac
  from the newest release, checks its SHA-256, puts it in `~/Applications` without an admin password, and opens
  it with no warning; the same script updates the app (only to a newer version) and uninstalls it. And a `.dmg`
  for a browser, with the app and a link to Applications. On GitHub's Mac machines: a wrong checksum, a damaged
  app and an older version are refused, a newer one replaces the running app, `--uninstall` leaves nothing, and
  a `.dmg` marked as a browser marks it is stopped by macOS, with a picture of what it says.
  `docs/RELEASING.md` says what changes once there is an Apple Developer ID.

## Decision
- **D-384 The install line is the Mac's way in without a warning; the `.dmg` says plainly what macOS does.**
  There is no Apple Developer ID, so the app is signed ad hoc. macOS checks an app only when it carries the
  quarantine mark, which browsers set and curl doesn't, so the install line opens the app as a signed one would.
  The `.dmg` is there for people who download from a page; since macOS 15 they go to System Settings → Privacy &
  Security → Open Anyway (Apple's own note). One script installs, updates and uninstalls, and the app runs the
  same script for its own update and uninstall, so that logic is written once for the Mac. Updates come only
  from this project's own releases (`releases/latest/download`), checked against the SHA-256 published beside the
  file, and only a newer version replaces the one there.
- **The install line is safe to stop and to run beside another cli-baton** (`scripts/install-app.sh`). It runs from
  one function called on its last line, so a download cut off halfway runs nothing. The old app waits beside the new
  one and comes back if the script is stopped before the new one is in place. With a task started from the app
  still running, an update or uninstall says so and changes nothing (D-332). With another cli-baton installed from
  the terminal or npm, uninstalling the app leaves that one's watcher at login, hooks and skills (D-340). Each is
  checked on GitHub's Mac machines.
