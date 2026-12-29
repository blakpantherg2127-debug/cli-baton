- **CI lives through a whole evening with the installed app** (`scripts/app-screens/evening.mjs`,
  `windows-app.yml`): with stand-in agents and takeover on, Claude Code stops at its limit, the watcher hands
  the task to Codex, Codex reaches its limit too, the task waits for the reset, then finishes, and Review shows
  it. At each step the window, the panel by the clock and the icon must say what is happening, and each is
  pictured; the window must stop offering "Finish it" soon after the task was taken over. The app draws its tray
  icon and its words for CI with `--icon-shot <mood> <file>`.
- **The icon by the clock says what is happening when a task waits or is done** (`CliBatonApp.cs`): the words
  beside it said only "cli-baton" while a task waited for a reset or was done; they now say so, and a failed task
  reads "needs you", as its icon already showed. Found by the evening check.
