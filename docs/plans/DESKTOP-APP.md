# Plan: a double-click app with an icon by the clock (Windows and Mac)

No code yet. One page on how cli-baton could be installed and used by someone who never opens a terminal.

## What it is for

Today installing needs a terminal (one line of `curl … | sh` or `irm … | iex`), and so do the dashboard
(`cli-baton dashboard`), phone messages (`cli-baton notify setup`) and settings. The app does those four
things with a double-click and a menu, and nothing else: the work is still done by the same `cli-baton`
that runs now, and the page people look at is the dashboard that already exists.

## What the person sees

1. They download `cli-baton.dmg` (Mac) or `cli-baton-setup.exe` (Windows) and open it.
2. An icon appears in the menu bar (Mac) or by the clock (Windows), and the watcher starts at login.
3. The icon's menu: **Open dashboard** · **Pause / Resume** · **Phone messages…** · **Settings…** ·
   **Check for updates** · **Quit**. The icon changes when a relay runs, waits for a reset or needs you.
4. First start: a short window asks the same four questions as `cli-baton settings guide`, then offers
   phone messages. Both can be skipped.

## How it is built

| Part | Choice | Why |
| --- | --- | --- |
| Window and tray | [Tauri v2](https://v2.tauri.app) (tray icon, menu, a webview that shows the dashboard) | One small codebase for both systems, a native webview instead of a bundled browser, and a documented way to ship a helper binary ("sidecar"). Electron would work too but ships a whole browser (about 100 MB); two native apps (Swift and C#) would double the work. |
| The engine | cli-baton as a [Node single executable](https://nodejs.org/api/single-executable-applications.html), run by Tauri as its sidecar | No Node install needed. The app starts `cli-baton watch` and `cli-baton dashboard --port 0` and reads their output; it never reimplements them. The SEA feature is marked "active development" in Node 26, so the build must be tested on each Node update. |
| Setup steps that need typing | Small dialogs that call `cli-baton notify setup <service>` and `cli-baton settings set` with what was typed, piped in (both already read answers from a pipe) | The secret goes straight to the private file, as now; the app keeps nothing. |
| Updates | Tauri's updater, with signed update files | `cli-baton upgrade` stays for script installs. |

The dashboard is the app's only screen: anything the app can do, the dashboard and the command line can do too.

## The hard parts

- **Signing.** An unsigned app is blocked by macOS Gatekeeper and warned about by Windows SmartScreen,
  which a first-time user can't get past. Mac needs an Apple Developer ID and notarization; Windows needs a
  code-signing certificate (believed: about $99 a year for Apple, a few hundred dollars a year for Windows;
  to check before deciding). This is the one cost that can't be designed away.
- **Agents still come from their own installers.** The app finds Claude Code and Codex (also the copies inside
  their desktop apps, D-262) but does not install them; it links to their own downloads.
- **git.** A relay needs git on the computer. The Windows installer can offer Git for Windows as the install
  script does now; on a Mac, the system offers the developer tools on first use.
- **Two copies.** Someone who installed with the script and then the app would run two watchers. The app
  checks for a running watcher first (the existing `watch.pid` lock already refuses a second one) and
  adopts the script install if there is one.

## Steps, smallest first

1. Build the SEA in CI for Windows x64, Mac arm64 and Mac x64, and run the existing beta check against it.
2. A Tauri tray app with Open dashboard, Pause/Resume and Quit, unsigned, for testers.
3. The first-start questions and the phone-messages dialog.
4. Signing and notarization, an installer for each system, then the updater.

Each step is usable on its own, and none changes how the command line works.
