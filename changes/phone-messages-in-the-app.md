- **Phone messages, set up in the app** (`notify-app.js`, `notify-setup.js`, `dashboard.js`, `app.js`, `base.css`,
  D-366). Settings has a "Phone messages" part: pick ntfy, Telegram, Discord or Slack (Apprise too, where it is
  installed), and the app walks through `notify setup`'s own steps one at a time, the same code as the command,
  then sends a test message. When something doesn't work it says why in the setup's own words and saves nothing,
  or, when only the test message failed, asks whether to keep it anyway. Each service set up has "Send a test" and
  "Turn off"; one set in the environment says so. A key or a webhook address is typed into a password field, goes
  straight to the setup and is never sent back to the page, written to a log or put in a report; the page only
  ever gets the services' names. Only this computer's own page can do any of it: a paired phone can't read or set
  it up. `test/phone-in-app.test.js` keeps this, with a stand-in Telegram and ntfy.

## Decision
- **D-366 The app asks notify setup's own questions.** One setup code for the command and the page: each question
  carries how a screen shows it (a button where a terminal waits for Enter, a label, what an empty answer means),
  and the page answers it over the token-only `/phone` endpoints, one question at a time.
