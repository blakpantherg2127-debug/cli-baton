- **Notifications come from the cli-baton app** (`src/wall.js`, `mac/app/main.swift`, `windows/app/CliBatonApp.cs`,
  D-396). Before: on a Mac they showed as Script Editor's, on Windows as Windows PowerShell's, and a click opened
  nothing. After: with the app, they show with its name and icon, and a click opens the window, a finished task on
  Finished and anything else on Home (also while the window is still loading), and brings the window to the front.
  A cli-baton from the terminal uses the app beside it too, when that app is new enough to know `--notify`. On a Mac, the app asks, when macOS has no
  answer yet, at the end of its first start, or, for someone who set cli-baton up in the terminal, the first time the
  window shows; at most once per version, and again at a later start when nobody answered. Without the app,
  or while its notifications aren't allowed, they show as before. Phone messages and their settings are unchanged.

## Decision

- **D-396 The app shows cli-baton's notifications, and cli-baton shows each once.** cli-baton runs the app with
  `--notify`, which answers whether the system took it. Only when it didn't (not allowed, or a failure before it was
  handed on) does cli-baton show it the old way. On Windows only an answer that says they're turned off counts as not
  allowed (for a name it hasn't shown anything for yet, Windows answers nothing), and a notification counts as shown
  as shown by the app once it was handed to Windows (an error or no answer after that, or Windows keeping nothing,
  as with "show in notification center" off), so it is never shown twice. An answer that doesn't come in time counts as shown, so one
  notification is never shown twice. On Windows the app's name comes from its Start menu shortcut, which carries
  it as `System.AppUserModel.ID` (an entry under `HKCU\Software\Classes\AppUserModelId` alone isn't enough: on
  GitHub's Windows, Windows then gives no answer on whether it may show one, and cli-baton goes the old way), and a click opens `cli-baton:home` or `cli-baton:finished`. Any web page can
  ask for such an address, so with one the app takes nothing else from its command line. Only the first argument can
  be one, decided by the scheme alone in any case: a notification's own title ("cli-baton: …") never is. The check sends every title cli-baton uses, read
  from its code. On GitHub's Macs nobody can answer macOS's
  question, so the check gives the answer by a switch (`CLI_BATON_TEST_NOTIFICATIONS`: yes, no or waiting) and checks
  each: asked once, the app goes on while it waits, and each notification is shown once.
