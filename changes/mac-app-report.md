- **Copy a report in the Mac app** (`mac/app/main.swift`, `mac/build.sh`, `scripts/mac-report-check.sh`, D-389). On the
  screens that say something went wrong, and on the app's own "couldn't start" screen, it puts the engine's report
  on the clipboard: cli-baton's and macOS's versions and the last lines of the log, without names, folders,
  projects, prompts or keys. When the engine can't run, it copies the versions and why, with no log lines.
  Checked on GitHub's Mac machines with the Windows step's made-up log and the Mac's own user and computer names.
