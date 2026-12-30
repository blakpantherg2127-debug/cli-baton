- **The app says why a task stopped in a sentence written for it** (`relay.js`, `dashboard.js`, `app-view.js`,
  D-358). Each way a relay can stop (stuck or unable to run) now keeps a short reason for the screen next to its
  log line, such as "the agents made no progress in 4 turns" or "3 tests fail after 2 tries on the same code".
  The app shows that reason. For an older relay with only its log line, it shows the first sentence without
  backticks, and a long text is cut after a word with "…", never in the middle of a word and never as "….".
  Found for real: "… (snapshots, golden files) w…." on the app's screen. Goals that are too long for the
  headline are cut the same way.

## Decision
- **D-358 The app's texts are written for the app, not cut from the relay's log.** The log line stays for the
  terminal and the summary; the screen gets a reason of a few words.
