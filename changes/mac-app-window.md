- **A cli-baton app for a Mac** (`mac/app/main.swift`, `mac/build.sh`, `mac/pins.json`, `.github/workflows/mac-app.yml`,
  D-383). A window with the same page as the Windows app, and an icon in the menu bar that shows whether an agent
  works, waits or needs you; a click opens the small panel, and closing the window keeps it in the menu bar.
  It brings its own Node (pinned to a version and a SHA-256), and uses a cli-baton installed with the install
  line, with its settings, when there is one. Cmd+W, Cmd+Q and Cmd+comma (Settings) work, and it goes full
  screen. It is built and started on GitHub's Mac machines, Apple silicon and Intel, with a picture of the
  window. It is signed ad hoc: there is no Apple Developer ID yet.
- **The Mac window shows the sky to the top** (`mac/app/main.swift`, `app/base.css`, `app/app.js`, D-388). The title
  bar is see-through, with no title, and the three window buttons sit on the sky; the top strip still moves the
  window and a double-click on it does what the Mac is set to. The page keeps that strip free, also in full screen
  and in the smallest window. On the welcome page, nothing of the next row shows under the buttons in WebKit any
  more. The checks look at the welcome page in WebKit with no agent installed at 1024 × 642, take pictures of the
  home page with an agent working (smallest and large window), of the small panel and of the menu bar icon in a
  light and a dark menu bar, and check that the window closed and opened again from the menu bar or the Dock
  shows the page where it was.

## Decision
- **D-383 The Mac app is a small native window around the same page, like the Windows app, not Tauri.** The old
  plan (docs/internal/plans/DESKTOP-APP.md) chose Tauri for one codebase on both systems and a Node single
  executable as the engine. Windows went another way (D-331): a small native window in the language the system
  ships (C# with WebView2), Node itself beside it, and the page the dashboard already serves as the only
  screen. For the Mac, the same shape is best for three reasons. The page, the engine and every word already
  live in one place, so the native part is only the window, the menu bar icon, the panel and the processes,
  which is small in either Tauri or Swift; Swift with AppKit and WKWebView needs nothing but Apple's own
  compiler, where Tauri would add Rust and its own packages to pin, build and keep up to date for one window.
  The system's own WebKit follows reduced motion, reduced transparency, VoiceOver and dark mode by itself. And
  the engine stays plain Node with its files, as on Windows, so the same install, update and uninstall rules
  apply, where a single executable is still marked experimental in Node. The cost: two small native parts,
  C# and Swift, each about the size of the other, with no logic in either that the page or the engine has.
  One app is built for each kind of Mac (Apple silicon, Intel), because Node is; a universal app would be
  twice the size for everyone.
- **D-388 The page keeps a Mac window's title bar free; the window doesn't cut the page.** The window tells the page
  the title bar's height (`top`, 0 in full screen and in the panel), and the page adds it above its top parts
  (`--win-top`) and, in a small window that scrolls, lays a band as tall as it under the buttons, as the floor does
  under the bar at the bottom. A strip of the window over the page's top edge moves the window, because the page
  can't. WebKit keeps a sticky row a little above its scroller's edge where Chromium doesn't, so the welcome page's
  buttons carry their paper 14px further down as a shadow; nothing follows them, so nothing is hidden by it.
