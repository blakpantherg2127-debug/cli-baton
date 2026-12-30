- **Review shows what changed in each file** (`file-diff.js`, `dashboard.js`, `app-view.js`, `app.js`, `base.css`,
  D-363). A changed file in Review opens to show its added and removed lines with the lines around them, each
  marked with a sign and, for a screen reader, the word "Added" or "Removed", so not by colour alone; long lines
  wrap at the app's width. The lines come from the dashboard's new `/diff`, read when the file is first opened:
  only a file the work changed, of finished work the page lists, as text the page sets as text, with keys and
  passwords hidden as everywhere else. A file that isn't text, or that a tool makes (a lock file, built output),
  says so instead; a large one shows its first 1,200 lines and how many more there are. A private key is hidden as a whole:
  the redactor now knows such blocks, for everything that uses it (a block cut off before its end is hidden to the
  end), and Review finds them in the whole file, so a change in the middle of a key shows none of it either. In
  Review the list of files grows with the page and only an opened file scrolls. An opened file stays open
  and where it was scrolled when the page refreshes. `test/file-diff.test.js` keeps this.

## Decision
- **D-363 The changes are read one file at a time, when it is opened.** Reading every file's lines with the report
  would make every refresh of the open app as heavy as the work is large; one file on a press costs one git
  process, only for the person looking.
