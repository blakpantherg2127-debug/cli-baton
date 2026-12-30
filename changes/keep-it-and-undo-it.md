- **Keep it, and Undo it** (`keep.js`, `dashboard.js`, `app-view.js`, `app.js`, D-362). Finished work has a Keep it
  button that puts it into the branch it was for, from the app, and then Undo it, which takes exactly that back out.
  Before anything changes it looks: changes not saved in git, a merge, rebase, cherry-pick, revert or bisect under
  way, another branch checked out, conflicts with the branch, work that changed since it was shown, a task still
  running there, or Claude Code or Codex writing in that folder in the last two minutes; any of these and nothing
  changes, with one sentence saying why and what to do. Work done in place (a hand-over, on the relay's own branch,
  with the stopped session's unsaved work in its first commit) ends with the folder back on the person's branch
  and all of it in. Undo moves the branch back only when nothing came after and it wasn't sent anywhere;
  otherwise one new commit takes the work out and what came after stays. No reset over changes, no force push,
  nothing sent. Each step is written down first, so one stopped halfway is finished or put back the next time the
  app starts or the button is pressed. Only from this computer's own page; a paired phone sees the work, not the
  buttons. The commands to do it by hand stay, folded under "Do it by hand instead". `test/keep.test.js` keeps
  this with real git repositories.

## Decision
- **D-362 Keep it runs no git hooks and opens no editor.** The work was already checked by the project's tests and
  checks; a hook that edits files or waits for an answer would leave a half-done merge behind a window with no
  terminal to answer it, and a failing one would stop Keep it with a message the person can't act on. Git runs with
  an empty hooks folder and `GIT_EDITOR=true`; commits are signed as the person's git settings say.
