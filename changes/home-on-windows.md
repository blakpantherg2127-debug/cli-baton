- **On Windows the agents' folders are looked for where the agents have them** (`src/home.js`, `test/home.test.js`): in
  your user folder, also when `HOME` names another one, as Git Bash does and some companies do with a network drive. Then
  cli-baton found none of your sessions and noticed no limit.
