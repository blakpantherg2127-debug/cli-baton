- **The installer's "Start with Windows" stays readable while it installs** (`test/app-release.test.js`): the
  check box was disabled during the install, and Windows draws disabled text in a grey that is almost black
  on the window's dark blue. It now keeps its colours and only stops taking clicks until the install ends.
