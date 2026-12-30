- **The app names its hours and says who is checking** (`app-view.js`, `relay.js`, `dashboard.js`). Seen in a real
  hand-over: a timeline of 35 minutes had no time on it at all, and while Antigravity checked the finished work the
  app said "Turn 2". It now says "Antigravity is checking the work on …", and any length of time has at least two
  named times. The list of changed tests has the same thin scroll bar as the pages.
- **The app keeps your place while you read** (`app/app.js`). It refreshes every 15 seconds, and each time "What was
  checked" closed, the list of changed tests went back to its top, and a card's button lost the keyboard focus. What
  you opened stays open and lists stay where you scrolled them; the browser check on every change now tries this.
