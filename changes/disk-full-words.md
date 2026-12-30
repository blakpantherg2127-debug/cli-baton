- **A full drive or a held file is said plainly in the app** (`test/app-view.test.js`): when saving a setting
  or pressing a button failed because the drive was full or another program held a file, the app showed Node's
  error (`ENOSPC: no space left on device, open '…'`). It now says "The drive is full, so cli-baton couldn't
  save that. Free some space, then try again." or that another program, often antivirus, is using the file.
