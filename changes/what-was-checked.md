- **"What was checked" says what was asked, and no longer shows broken text** (`app.js`, `dashboard.js`,
  `app-view.js`). Found by hand on a real PC: it read "Branch baton/relay-… from , [object HTMLElement], not merged
  yet.", because a list was given inside the list of children, and it listed nothing that was checked, though
  the seven things asked for were each shown to hold. The page's `el()` now flattens nested lists, and the
  screenshot run fails on "[object " anywhere on any page. A finished task now lists what was asked, in the
  person's words, each with how it was shown ("npm test passes", "shown in src/money.js line 12"), from the
  relay's own record of the requirements.
