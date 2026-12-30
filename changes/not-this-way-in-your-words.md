- **"Not this way", in your own words** (`dashboard.js`, `app-view.js`, `app.js`, `base.css`, D-365). Finished
  work, and a question about changed tests, have a "Not this way" box: say what should be different, and the work
  carries on from its branch with those words (`relay --resume --correct`). They reach cli-baton as one argument,
  never through a shell, exactly as typed (up to 4,000 characters; no control characters). On a question, sending
  it empty keeps the tests as they were, as the button did. What is typed is kept on this computer until it is
  sent, through a refresh (the words, the focus and the caret stay) and through a send that fails; once
  cli-baton has it, the box says "Received". `test/not-this-way.test.js` keeps this.

## Decision
- **D-365 A person's words go to the agent as one argument.** `--correct` already takes them and records them as
  what was asked; passed by `spawn` without a shell, nothing in them is read as a command on any system.
- When the words being typed make the cards taller than the room above the glass bar, the cards scroll instead of
  going under it. Only then, so their shadows stay as they are otherwise.
