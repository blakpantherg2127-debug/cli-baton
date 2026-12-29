- **CI checks two users on one computer** (`windows-app.yml`, `windows/test/as-user.ps1`): a second Windows
  user, whose name has a space and non-English letters, installs the app, starts the window, finishes a relay
  with stand-in agents in a folder under their name, runs the installer again as an update does, and
  uninstalls, while the first user's own install stays as it was and still starts.
