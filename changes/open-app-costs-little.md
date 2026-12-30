- **The open app costs almost nothing while nothing changes** (`dashboard.js`, `git-stamp.js`, `pr-ready.js`,
  `stopped-sessions.js`, `relay.js`, `supervise.js`, `learn.js`, `track-record.js`). Measured on a busy computer
  made for it (`scripts/refresh-cost.mjs`: 300 Claude Code and Codex sessions, 40 projects, 30 finished tasks):
  each refresh of the page (every 15 seconds) and of the icon by the clock (every 45 seconds, also while the page
  is hidden) started 45 git processes, read 32 files and the tails of 30 logs again (about 940 KB), took about
  390 ms and held up other requests for about 230 ms. Now a refresh when nothing changed starts no process,
  reads no file, takes about 13 ms and holds up other requests for at most 8 ms. Git is asked again only when a
  branch, the checked-out branch, the remotes or gh's sign-in can have changed, read from the file system; a
  relay's state, a log, the event log, the settings, what was learned and the track record are read again only
  when the file changed; and the first look starts its processes two at a time, so it holds nothing up for more
  than about 20 ms. Finished tasks waiting to be merged are asked about again only when a branch moved, not every
  10 minutes (a pull request's state, which is on GitHub, still is). `test/refresh-cost.test.js` keeps this.
