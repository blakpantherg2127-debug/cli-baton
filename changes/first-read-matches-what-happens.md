- **`status` no longer calls an agent that isn't signed in "ready"** (`bin/cli-baton.js`). Found following the
  README on a clean Linux with Claude Code installed but not signed in: each agent read "not signed in", and
  the lines under them said "best ready: claude-opus, …"; after a first try they said "not signed in until
  5:52 AM" and "none ready; next at 5:52 AM", as if a limit would end then. A signed-out agent is now left out
  of "ready", has no time after it, and when no agent is signed in the line says to sign in first.
- **The release build checks that it runs from the version's tag** (`windows-release.yml`). `docs/RELEASING.md`
  says to start it from the tag `vX.Y.Z`; started from `main`, it built whatever `main` held under that
  version's name.
- **CI runs the README's install line on a clean Windows, macOS and Linux** (`ci.yml`, "the README's install
  line"): the script from the commit, installing the commit, then `doctor`, `upgrade` and `uninstall`, and
  checks that nothing is left. Nothing ran `install.ps1` before.
