- **Copy a report, built by the engine for the apps** (`src/app-report.js`, `cli-baton app-report`, D-389). The app's
  version and the system's, then the last 40 lines of the app's log, with names, folders, quoted words and keys
  taken out, by the same rules as the Windows app's own (D-347). It only prints; the app puts it on the
  clipboard. The Mac app uses it; the Windows app keeps its own for now.

## Decision
- **D-389 One report for both apps, in the engine.** The Windows app cleans its log in C#. The Mac app would have
  needed a Swift copy of the same rules, so they moved to Node instead, where both apps can run them, checked
  against the same made-up log and every line watch and the dashboard can print, as the Windows step checks its
  own. .NET's `\w` knows every alphabet and JavaScript's doesn't, so the rules spell it out. Windows can switch to
  it in its own pull request and drop its copy. When the engine itself can't start, the app still copies its
  own version, the system's and why it couldn't start, with no log lines, since nothing cleaned them.
