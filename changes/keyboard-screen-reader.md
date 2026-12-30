- **Every page works with the keyboard alone, and in Windows' high contrast** (`scripts/app-screens/shoot.mjs`):
  the picture run now walks every page, the first start and the panel with the Tab key, and opens the main
  states in high contrast. It found, and this fixes: each refresh of an open page (every few seconds) put the
  focus back at the top, so the Tab key never got far on the first start or Settings; Escape closed a page but
  left the focus on the headline instead of the button that opened it; and in high contrast the page buttons
  other than the current one had no edge. On the first start, the two "How to install it" links now say which agent
  each is for, so a screen reader's list of links tells them apart. What a screen reader reads on each page is kept with the pictures.
