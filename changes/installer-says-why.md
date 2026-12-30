- **The installer says why it couldn't install, and what to do** (`windows-app.yml`): a file held by another
  program (antivirus checking the new files, a window open in the folder) gave Windows' own error text, and a
  full drive was found only halfway through unpacking. It now checks for room first ("cli-baton needs about
  N MB and M MB is free"), says plainly which of the two happened and to run the installer again, and says that
  nothing was changed. A half-unpacked copy is removed.
  When an update fails partway, it no longer says that nothing changed if something did: when the old copy
  couldn't be moved back either, it says where it is (the next run puts it back first); when a step after the
  new version was in place failed, it says so and lists what is missing. An app the update closed is opened
  again whenever the update stops.
