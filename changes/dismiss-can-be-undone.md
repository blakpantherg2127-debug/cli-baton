- **Dismiss can be undone, and leaves the timeline as it was** (`dashboard.js`, `app-view.js`, `app.js`). Found by
  hand: Dismiss couldn't be undone, took the task off the timeline as well, and the page then said "Nothing
  finished yet." The message after Dismiss now has an Undo button (the same request with `undo` takes the mark
  away). Finished has "Show dismissed" at its bottom, with "Bring back" on each task of the last 7 days, and with
  only dismissed tasks it says where they are. The timeline keeps every task's turns and its finish mark:
  dismissing leaves the lists, not what ran.
  An open page leaves room for the message, so it covers nothing.
