- **The timeline says "Getting ready" before the first turn, and draws each turn from its own start**
  (`dashboard.js`, `app-view.js`, `relay.js`, `app/app.js`, D-352): while the project's tests run once before
  the work starts, the line said "Nothing ran in the last 8 hours." under a headline that said cli-baton was
  working. That time is now drawn as Getting ready, and the line under the headline says the project's tests run
  once first. A finished turn ran on the line from the end of the turn before it, so a wait read as work; a turn
  now records when it started and is drawn from there. A goal whose first line ends in a colon is quoted
  without it.

## Decision
- **D-352 The timeline draws only what happened when it happened: getting ready before the first turn, and
  each turn from its recorded start.** A turn recorded before D-352 has only its end and is drawn as before.
