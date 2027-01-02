- **The app can list and save who finishes your tasks, with every agent cli-baton can use** (`src/app-agents.js`,
  `src/dashboard.js`, `src/app-view.js`, D-399). Before: the first screen named only Claude Code, Codex,
  Antigravity and Gemini CLI, and OpenCode and Pi got no work until someone ran `cli-baton models` in a terminal.
  After: the dashboard answers `/agents-order.json` (who finishes tasks, first to last; what is not used yet;
  what only checks finished work), `/agents-find.json` (another OpenCode model by part of its name) and
  `POST /agents-order`, all behind the token, in the same file as `cli-baton models`. Each agent says what it does
  and whether cli-baton notices its limit by itself. The first screen has a row for every agent on the computer,
  Claude Code's and Codex's even when they aren't, and one line for the rest.

## Decision

- **D-399 The Agents page calls `cli-baton models`' own logic.** Listing, finding and saving are pick-models.js's,
  and the order is kept in model-order.json, so the app and the terminal always agree. An OpenCode model never used
  there is asked the same one short question first, and left out with what came back. An OpenCode model added
  while the dashboard runs is an agent from then on, as in a cli-baton started after it.
