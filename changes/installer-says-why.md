- **The installer says why it couldn't install, and what to do** (`windows-app.yml`): a file held by another
  program (antivirus checking the new files, a window open in the folder) gave Windows' own error text, and a
  full drive was found only halfway through unpacking. It now checks for room first ("cli-baton needs about
  N MB and M MB is free"), says plainly which of the two happened and to run the installer again, and says that
  nothing was changed. A half-unpacked copy is removed.
