- **A Mac without Apple's command line tools no longer opens Apple's install window at every git call**
  (`src/mac-git.js`, D-393). When git would be `/usr/bin/git` and `xcode-select -p` says the tools aren't there,
  cli-baton puts a `git` of its own first on the PATH for itself and what it starts: it opens nothing, says what to
  do, and counts as no git. Once the tools are installed it runs theirs, without a restart. The Mac app offers
  Install Git, which asks macOS for its tools, beside the link.
- **Projects in Documents, on the Desktop or in iCloud Drive** (`mac/app/Info.plist`, `src/app-view.js`, D-394). macOS's
  question now says why cli-baton asks. When someone said no, the page says macOS keeps cli-baton out of that folder,
  and where to change it, instead of "Another program is using one of cli-baton's files".

## Decision
- **D-393 One guard for every git call, not one per caller.** cli-baton starts git from two dozen places, directly
  and through agents. A stand-in `git` first on the PATH, only on a Mac whose git is Apple's stand-in without the
  tools, covers them all. It asks `xcode-select` each time, so it steps aside as soon as the tools are there.
- **D-394 macOS's folder question is answered in its own words.** While the app is signed ad hoc, macOS may ask again
  after each update; that goes with a Developer ID (docs/RELEASING.md), not with more code.
