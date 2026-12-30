- **Four small things found by clicking through the app by hand** (`app.js`, `app-view.js`, `index.html`,
  `base.css`, `CliBatonApp.cs`).
  - The first start was an empty dark window for about 6 seconds. The window now says "Starting…" at once, until
    its first page is there. CI starts it with a dashboard that waits 10 seconds and reads "Starting…" from the
    window within 2 seconds, with UI Automation.
  - "Check again" on the welcome page gave no sign that it did anything. It now says when it last looked
    ("Looked at 9:54:12 PM.").
  - Short bars on the timeline had no name at all. The bar under the pointer now shows its agent and times, and
    the arrow keys stop at a bar narrower than one step instead of skipping it, so its name is read out.
  - Turns of the same agent on the same task that follow each other are one bar.
- **The arrow keys move the lens away from now.** A drag near now snaps to now; the arrow key's step is smaller
  than that, so the first press snapped straight back and the lens never left now. Found by the screen check
  that walks every bar with the arrow key.
