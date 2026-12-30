- **What can go wrong for someone's computer, read and tried before strangers install it** (`dashboard.js`,
  `remote-access.js`, `app-view.js`, `notify.js`, `Setup.cs`, D-361). Four things were real and are fixed:
  on Linux, another user of the computer could read the one-time code from the browser's command line and trade
  it for the dashboard's token first (tried as a second user: it got the token; now the dashboard asks the system
  which user's program is asking, and refuses another's); the full dashboard put a branch name, a relay's id and
  a folder from a project's files into a command to paste without checking them, and linked any address saved as
  a pull request, a script too (now only plain names go into a command, and only an https address is a link,
  as the app's page already did); a Slack message carried `<!channel>` and hidden links as Slack reads them (now
  escaped); and the Windows installer, given `--dir`, deleted any folder named like its own beside it, someone's
  `Tools.old` too (now it stops and says so). The README says what leaves the computer, where and when.
  `test/text-from-projects.test.js`, `test/app-in-browser.test.js`, `test/purge-links.test.js` and the
  installer's Windows checks keep this.

## Decision
- **D-361 Text from a project or an agent is shown, never run.** A branch, a relay's id, a folder or a link
  read from a project's files goes into a command to paste only when it is a plain name, and is a link only
  when it is an https address; otherwise it is shown as text. Those files can come with a cloned repository,
  so they are treated like anything else a project says.
