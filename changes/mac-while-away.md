- **What a Mac does while you're away is checked on GitHub's Mac machines** (`scripts/mac-while-away.sh`, D-386):
  `watch --install` writes a LaunchAgent that macOS reads and runs now and at every login, and `watch --uninstall`
  takes it out; a notification is handed to macOS; and while an agent works, caffeinate keeps the Mac from
  going to sleep by itself, and lets go when the relay ends.

## Decision
- **D-386 What can't be checked on a machine is said plainly.** GitHub's Mac machines can't close a lid, sleep,
  log out or look at the screen. So the check shows what cli-baton holds (the LaunchAgent as launchd runs it,
  caffeinate's assertion in `pmset -g assertions`, osascript's answer), and the docs say the rest: closing the
  lid puts a Mac to sleep all the same unless it is on power with an outside display, and the relay stops with
  it; macOS shows "Background Items Added" once for the watcher, under the name of the Node it runs on; and a
  notification sent through osascript shows as Script Editor's, only if Script Editor may show notifications.
  The Mac app can send its own notifications later; until then these are the known limits.
