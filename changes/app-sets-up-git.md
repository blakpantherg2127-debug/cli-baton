- **A session that stopped in a folder without git can be set up from the app** (`git-setup.js`, `dashboard.js`,
  `app-view.js`, `app.js`, D-360). Found reading the README as someone who only uses the desktop apps: the app
  could only say to run `git init` in a terminal. "Needs you" now says why in one sentence (cli-baton keeps the
  work on a branch of its own, so the folder has to be a git project first; nothing leaves the computer), and
  offers two ways: **Set it up**, or the same three commands, each with Copy. Before the button is pressed, the
  card shows how many files the first commit takes and how large, and what is left out and why: files that look
  like a secret (by name, or holding a token or a private key, by the check cli-baton already uses on its work)
  and built or downloaded folders (`node_modules`, `dist`, …). Where there is no `.gitignore`, one is added that
  names them; one that is there is never changed, and what is left out stays out through git's own list for
  that copy. A home folder, a drive, Desktop, Documents and Downloads are refused, as is a folder with more than
  20,000 files. With no git name and email yet, that one commit gets a neutral one, and git's settings stay as
  they were. Without Git on the computer, the card says where to get it. The button works only from this
  computer's own page, only for a folder of a session the page lists without git, and only when pressed.

## Decision
- **D-360 The app may make a folder a git project, on one press, and shows what it commits first.** The other
  answer, telling a desktop-app user to open a terminal, stopped the person the app is for at the first limit.
  The commit takes only files that aren't left out, so nothing secret or built goes into the history.
