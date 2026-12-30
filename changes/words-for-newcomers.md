- **The app's words, read as someone who has never seen cli-baton** (`app.js`, `app-view.js`, `notify-setup.js`,
  `notify.js`, D-368). Every screen and message was read once in order, as a newcomer meets it:
  - **Words nobody outside knows:** "relay messages" in the phone setup's last line is now "messages from
    cli-baton". "On a branch of its own" is said where a git user reads it (Review's details, "Do it by hand
    instead") and plainly elsewhere: the work is saved separately until you keep it. After "Finish it"
    the app says that the agent works in the same folder, so its files are best left to it until it is done. "A first commit of 3 files" is now "saves its 3 files in it as the first step".
  - **One name for one thing:** another agent finishing a stopped task was "Finish it" on the card and "Take
    over by itself" in Settings; the switch is now "Finish it by itself at a limit". A phone message said
    "stuck" where the app says "couldn't be finished"; now both say "couldn't be finished".
  - **A next step where there was none:** cli-baton not answering (close it and open it again if it stays), a
    sign-in that couldn't be read (open the agent and check), Settings that can't be read, a file's changes that
    couldn't be read, and a test message that didn't arrive.
  - `test/app-words.test.js` keeps "relay" and "baton" out of the app's words, and "branch" where git users read.

## Decision
- **D-368 The app speaks to someone who doesn't use git.** "Branch", "commit" and "merge" appear only where the
  person chose the git view (the details and the commands to copy). Everywhere else the words say what happens to
  their own work.
