- **CI updates a real older install** (`windows-app.yml`): it builds the installer of 134901f from that commit,
  installs it without the start with Windows, opens its window and changes a setting, then runs the new
  installer over it with the window open, and again while a task runs on the app's own Node. The setting, the
  start with Windows choice and the task survive, the update waits for the task, and no folder is left behind.
