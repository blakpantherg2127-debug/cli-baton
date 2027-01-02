- **Choose who finishes your tasks in the app, with every agent cli-baton can use** (`app/app.js`, `src/app-agents.js`,
  `src/dashboard.js`, D-399). Before: OpenCode and Pi were called "Ready", though they got no work until someone ran
  `cli-baton models` in a terminal. After: the Agents page shows the order `cli-baton models` keeps, first to last, in
  the same file. Move one up or down, leave one out, or add one: an OpenCode model you used lately, Pi, one you left out,
  or another OpenCode model found by part of its name. Each change is saved at once. Before one is added, the page says
  what it may cost, and that a new model is asked one short question first. A model at its limit says so in its own row.
- **The first screen has a row for every agent on the computer** (`src/app-view.js`, `src/first-run.js`), signed in or
  not, and one line for the rest. "Check again" looks again. With only OpenCode or Pi, the first screen, `cli-baton`,
  `doctor` and `setup` say that it is installed and how to add it.
- **An agent at its limit keeps its place in the order** (`src/pick-models.js`), in the app and in `cli-baton models`.
- **An agent that couldn't be reached, or took too long, says so** (`src/app-view.js`) and when it is asked again; the app
  called it "at its limit" for those minutes.
- **The keyboard keeps its place on a page** (`app/app.js`): after a change, the focus stays with what you changed.

## Decision

- **D-399 The Agents page calls `cli-baton models`' own logic.** Listing, finding and saving are pick-models.js's,
  and the order is kept in model-order.json, so the app and the terminal always agree. An OpenCode model never used
  there is asked the same one short question first, and left out with what came back. An OpenCode model added
  while the dashboard runs is an agent from then on, as in a cli-baton started after it: the running dashboard's
  OpenCode agents are brought in line with the file at every call. One save at a time, none over an order saved
  meanwhile, at most three new models asked at once; a failed write leaves the old file whole. What can't be found just
  now (being installed again, say) isn't on the page and keeps its place in the file. Only OpenCode
  models known to be free go without the cost warning (OpenCode Zen sells the others).
