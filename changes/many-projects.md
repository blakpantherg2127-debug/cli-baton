- **CI times the window with 200 projects and 1,000 finished tasks** (`windows-app.yml`): a long-time user's
  state is made with example data (`windows/test/many-projects.mjs`), and the installed app's first screen must
  show within 5 seconds and not take more than twice as long as with nothing (GitHub's Windows computers vary). The smoke test now reports when the dashboard answered and when the first screen
  showed.
