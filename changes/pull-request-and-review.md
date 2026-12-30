- **"Open a pull request" is offered only where it can work, and says what happened** (`pr-ready.js`,
  `dashboard.js`, `app-view.js`, `app.js`). Found by hand: in a project without GitHub, it said "Opening the pull
  request…" and nothing more. The report now says for each unmerged finished task whether a pull request can be
  opened: a GitHub remote, and GitHub's command `gh`, installed and signed in (read at most every 5 minutes for
  each folder). Without them the button isn't offered, and the page says why in one sentence. With them, the
  page follows the process it started: "Opening the pull request…" while it runs, then the link, or "No pull
  request:" and the reason, with "Try the pull request again".
- **"Review" shows what there is to review.** Found by hand: it showed nothing. A finished task that isn't merged
  lists the files it changed with the lines added and removed, a button that opens the project's folder (only a
  folder the dashboard knows, only from this computer's own page), and the commands that look at the work and
  keep it, each with a Copy button.
