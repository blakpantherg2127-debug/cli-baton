- **The Mac app checked as hard as the Windows app** (`mac/app/main.swift`, `scripts/mac-hard-checks.sh`, D-390). On
  GitHub's Mac machines: with 200 projects and 1,000 finished tasks it opens about as fast as with nothing; killed
  while a task runs, the task carries on and its dashboard and watcher end with it; a slow first start says
  Starting…; a dashboard or watcher that stops is started again (three times in ten minutes at most); hidden at
  login it uses close to no processor; hidden for a minute, the page is let go and comes back where it was; hidden for ten minutes, the menu bar
  icon still shows within a minute that an agent stopped at its limit.
- **Its dashboard and watcher end with the app, also when it is killed** (`bin/cli-baton.js`). The Mac app starts
  them with its process number; they look every 2 seconds and end when it is gone, and take the number out at
  once, so a relay they start carries on, as a task should.

## Decision
- **D-390 The Mac app's background part ends with it, as a job object does on Windows.** macOS has no job object,
  and a process killed with -9 can't end its children. So the two it starts watch for it themselves, through an
  environment variable that they remove before anything else reads it. The icon reads the mood on its own about
  every 45 seconds while no page is there, as the Windows tray does, so no WebKit runs at login or after a minute
  hidden.
