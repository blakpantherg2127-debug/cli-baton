- **The app says when the settings file can't be read** (`test/app-view.test.js`, `test/app-first-start.test.js`):
  with a damaged `settings.json`, cli-baton starts no work, and the window said nothing about it. The report now
  carries `settingsUnreadable`, and the app shows it first under "Needs you", with what it means and a
  "Start over with the defaults" button that keeps the old file beside the new one (`settings.json.unreadable`),
  as `cli-baton settings reset --all` does.
