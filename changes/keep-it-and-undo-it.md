- **Keep it, and Undo it** (`keep.js`, `dashboard.js`, `app-view.js`, `app.js`, D-362). Finished work has a Keep it
  button that puts it into the branch it was for, from the app, and then Undo it, which takes exactly that back out.
  - **Prepared first, then one step.** Git puts the work together in its own storage (`merge-tree --write-tree`,
    then `commit-tree`, signed when `commit.gpgsign` is on), and the folder changes in one `merge --ff-only`. Undo
    with later work works the work out the same way (`merge-tree --merge-base`), so a merge commit inside the work
    is fine and no revert can stay half done. Undo with nothing after moves the files as a switch of branches would
    (a two-tree `read-tree`, which keeps what was staged), then the branch. Git 2.38 is needed to keep work that
    needs a merge, and 2.40 to undo with later work; an older git is named, and nothing changes.
  - **The person's work stays theirs.** Unsaved changes, staged or not, and untracked files in files the step
    doesn't touch come through byte for byte. When the step touches a file with changes of theirs, or adds a file
    where one of theirs already is (untracked or ignored), nothing changes and the file is named.
  - **A stop halfway** is finished when git shows the step done. Otherwise only a file whose content is exactly
    what the step writes is put back, and only when the folder is still as the step left it; anything else is
    theirs, left alone and named beside the button. No `merge --abort`, `clean` or switch of branches for
    something this didn't do itself.
  - One at a time in each folder, whichever task it is for. Work done in place ends with the folder back on the
    person's branch; Undo after it says that the person's own unsaved changes from before the hand-over go out
    too, and that the relay's branch still has them.
  - On screen: kept work says where it is ("In main since 8:10 AM"), with Open the folder first and Undo it as the
    quiet one. A refusal stays beside the button, and is asked again at each refresh until it no longer holds.
  - Only from this computer's own page; a paired phone sees the work, not the buttons. The commands to do it by
    hand stay, folded under "Do it by hand instead". `test/keep.test.js` keeps all of this with real git
    repositories, on Windows too.

## Decision
- **D-362 Keep it runs no git hooks and opens no editor.** The work was already checked by the project's tests and
  checks. A hook that edits files or waits for an answer would leave a half-done step behind a window with no
  terminal to answer it, and a failing one would stop Keep it with a message the person can't act on. Git runs with
  an empty hooks folder and `GIT_EDITOR=true`, and every message is given with `-m`.
