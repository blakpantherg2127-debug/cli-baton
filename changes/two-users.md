- **CI checks two users on one computer** (`windows-app.yml`, `windows/test/as-user.ps1`): a second Windows
  user, whose name has a space and non-English letters, installs the app, starts the window, finishes a relay
  with stand-in agents in a folder under their name, runs the installer again as an update does, and
  uninstalls, while the first user's own install stays as it was and still starts.
- **A user whose name has letters outside Windows' code page can install** (`Setup.cs`): the Start menu
  shortcut was made through WScript.Shell, which took its path in the computer's ANSI code page, so for such a
  user (`Łódź` on an English Windows) the path changed, the shortcut failed, and with it the whole install,
  leaving an app that couldn't be uninstalled. It is now made through Windows' own Unicode interface. Found by
  the two-users check.
