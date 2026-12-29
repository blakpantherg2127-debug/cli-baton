- **CI checks that the app follows Windows' text size** (`windows-app.yml`): with Settings > Accessibility >
  Text size at 200%, the window's page draws at twice the size, so its text grows with Windows'. WebView2 does
  this by itself; the check keeps it that way.
