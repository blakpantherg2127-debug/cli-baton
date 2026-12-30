- **"Not this way", in your own words** (`dashboard.js`, `app-view.js`, `app.js`, `base.css`, `cli-baton.js`, D-365).
  Finished work, and a question about changed tests, have a "Not this way" box: say what should be different, and
  the work carries on from its branch with those words. On a question, sending it empty keeps the tests as they
  were, as the button did.
  - The words reach cli-baton as one argument, `--correct=<words>`, never through a shell, exactly as typed (up to
    4,000 characters; no control characters). cli-baton takes that argument out before it looks for any option, so
    words like `--help` or `--full-access` stay words. Tested with the real cli-baton with `--help`,
    `--full-access`, `-- like this`, a line break, quotes and 4,000 characters, on each system CI runs on.
  - What is typed is kept on this computer until it is sent, through a refresh (the words, the focus and the
    caret stay) and through a send that fails. "Received" shows only once the work is running again: one that
    ends at once with an error says why, and the words stay in the box. "Received" belongs to the run it started.
  - While the box is open on a card, the list of changed tests above it gets small, so the answer, the box and
    Send fit in the window. If the cards are still taller than the room above the glass bar, they scroll instead
    of going under it.
  - Work that was kept and is then corrected offers Keep it again, for the new part.
  - `test/not-this-way.test.js` keeps this.

## Decision
- **D-365 A person's words go to the agent as one argument, `--correct=<words>`.** `--correct` already takes them
  and records them as what was asked. As one argument that cli-baton takes out before it reads options, and passed
  by `spawn` without a shell, nothing in them is read as an option or a command on any system. (`--correct <words>`
  as two arguments still works from a terminal, where the person chooses the words themselves.)
