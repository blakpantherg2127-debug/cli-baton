- **The Agents page: who finishes your tasks, first to last** (`app/app.js`, `app/base.css`, D-399). Before: the
  page called OpenCode and Pi "Ready", though they got no work until someone ran `cli-baton models` in a terminal.
  After: it shows the order `cli-baton models` keeps, in the same file. Move one up or down, leave one out, add
  one (an OpenCode model used lately, Pi, one left out, or another OpenCode model found by part of its name); each
  change is saved at once, and the terminal sees the same. Each agent says what it does, whether cli-baton notices
  its limit, and what to do with a task it stopped; before one is added, what it may cost and the one short
  question a new model is asked. Every button names the agent it moves, for the keyboard and a screen reader.
