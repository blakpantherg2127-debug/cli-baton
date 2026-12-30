- **The small window by the clock is as high as what is in it** (`app.js`, `base.css`, `CliBatonApp.cs`). Found
  by hand: it had two scroll bars, one of them at the bottom, and "Open cli-baton" was dark on dark. The page now
  says its height whenever it changes, and the app sizes the window to it (never more than most of the screen,
  where the page scrolls once, up and down only); by the clock at the bottom it grows upward. The page itself no
  longer has a scrolling box inside the page, nothing scrolls sideways, and the main button has the light colour.
  The screenshot run checks that the panel says its height, that nothing scrolls at that height, and that the
  main button stands out from the sky by at least 3:1.
