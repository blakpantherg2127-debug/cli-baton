- **The app's screen speaks to a Mac window too** (`app/app.js`, `src/app-view.js`, `src/dashboard.js`, D-382). The
  page takes messages from a Mac window (WKWebView's `cliBaton` handler) as it does from Windows' WebView2, and on
  a Mac it says "Open at login" and "the menu bar" where Windows says "Start with Windows" and "by the clock".
  `/setup.json` says which system it runs on, so the first start on a Mac links to the Codex app's and Git's
  pages for a Mac, not Windows'.

## Decision
- **D-382 One page, told which window it is in.** The Mac app shows the same `/app` page as Windows (see the
  Mac app's own decision). The page already talked to its window through `window.chrome.webview`; a Mac
  window's `window.webkit.messageHandlers.cliBaton` is wrapped to look the same, so nothing else in the page
  knows which window it is in, except the few words that name the system. Where Git comes from is one
  function, `gitLink(system)`, used by both the page and `git-setup.js`.
