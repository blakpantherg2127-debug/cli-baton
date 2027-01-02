- **Notifications come from the cli-baton app** (`src/wall.js`, `mac/app/main.swift`, `windows/app/CliBatonApp.cs`,
  D-396). Before: on a Mac they showed as Script Editor's, on Windows as Windows PowerShell's, and a click opened
  nothing. After: with the app, they show its name and icon, and a click brings its window to the front, a finished
  task on Finished and anything else on Home. A cli-baton from the terminal uses the app beside it too. A Mac asks
  for permission once, at the end of the first start; nobody answered, it asks again at a later one. Without the app,
  or while its notifications aren't allowed, they show as before. Phone messages and their settings are unchanged.

## Decision

- **D-396 The app shows cli-baton's notifications, and cli-baton shows each once.** cli-baton runs the app with
  `--notify`, and its answer decides. Shown, or handed to the system without a word on whether it showed: that was it.
  Not allowed, refused, or a failure before it was handed on: cli-baton shows it the old way. So none is lost, and none
  comes twice.
  - **Windows** knows the app's name from its Start menu shortcut (`System.AppUserModel.ID`); an entry under
    `HKCU\Software\Classes\AppUserModelId` alone isn't enough. It counts as shown when Windows kept it under that name.
    Kept nothing although its notifications are on ("show in notification center" is off): handed on, so not again.
  - **A click** opens `cli-baton:home` or `cli-baton:finished`. Any web page can ask for such an address, so the scheme
    alone decides, in any case: the app takes the page from it and nothing else from its command line.
  - **From the terminal**, cli-baton looks for the app where the installers put it, and uses one that knows `--notify`
    (from 0.2.2): an older one would open its window instead.
  - **A Mac's** own state decides whether to ask, at most once per version. On GitHub's Macs nobody can answer, so the
    check answers by a switch (`CLI_BATON_TEST_NOTIFICATIONS`: yes, no, waiting), and asks macOS itself once without it.
