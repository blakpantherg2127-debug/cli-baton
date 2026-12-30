- **Phone messages, set up in the app** (`notify-app.js`, `notify-setup.js`, `dashboard.js`, `app.js`, `base.css`,
  D-366). Near the top of Settings, a "Phone messages" row says what is on ("Telegram", or "Off") and opens to set
  it up. Pick ntfy, Telegram, Discord or Slack (Apprise too, where it is installed), and the app walks through
  `notify setup`'s own steps one at a time, the same code as the command, then sends a test message.
  - The first step says what is needed and how long it takes, for someone who has never done it, with a link to
    the service's own page.
  - While a setup runs the row stays open, and the step in progress is in view and has the focus. A step that
    takes longer than the page waits says it is still working, and the page asks again until it is done.
  - When something doesn't work it says why in the setup's own words and saves nothing, or, when only the test
    message failed, asks whether to keep it anyway. Each service set up has "Send a test" and "Turn off"; one set
    in the environment says so.
  - A key or a webhook address is typed into a password field, goes straight to the setup and is never sent back
    to the page, written to a log or put in a report; the page only ever gets the services' names.
  - Only this computer's own page can do any of it: a paired phone can't read or set it up.
  - `test/phone-in-app.test.js` keeps this, with a stand-in Telegram and ntfy. `shoot.mjs` shows each step at both
    sizes and checks that the step's question, field and buttons are in view.

## Decision
- **D-366 The app asks notify setup's own questions.** One setup code for the command and the page: each question
  carries how a screen shows it (a button where a terminal waits for Enter, a label, what an empty answer means),
  each service what it needs and its own help page, and the page answers one question at a time over the
  token-only `/phone` endpoints.
