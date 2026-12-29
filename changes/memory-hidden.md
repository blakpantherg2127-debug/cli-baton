- **Hidden by the clock, the app lets its page go** (`windows-app.yml`): with the window hidden for a minute
  or more, the page and the panel are closed and WebView2's processes end, as when the app starts at login;
  opening the window makes them again. While hidden for less than that, the page is suspended and asks
  WebView2 to hold less memory. CI measures the memory of the app and everything it started, open and hidden,
  and how long the page takes to come back.
