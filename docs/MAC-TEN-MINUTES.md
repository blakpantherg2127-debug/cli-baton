# Ten minutes with cli-baton on a Mac

GitHub's Mac machines build, start and take pictures of the Mac app on every change to it, but none of them is a
person looking at a Mac. This is what a person checks, with the .dmg from a draft release (or the install line
once it is published), in about ten minutes. Write down what you see at each step, and what you expected instead.

You need a Mac with macOS 13 or newer, and Claude or Codex (the app or its command) if you have one. Nothing here
signs in to an agent for you or sends anything anywhere.

1. **Get it.** Open the .dmg from the browser and drag cli-baton onto Applications. Open it from Applications.
   macOS says it can't check it for malicious software: choose Done, then in System Settings → Privacy & Security,
   Open Anyway. Take a picture of what macOS says, and note your macOS version. (With the install line instead,
   `curl -fsSL …/install-app.sh | sh`, it should open with no warning at all.)
2. **The first screen.** It shows which agents it found and which need signing in, and whether Git is there. Is
   it right about your Mac? Is any word cut off, or anything under the three window buttons at the top left?
3. **The menu bar.** An icon by the clock. Click it: a small panel. Close the window with Cmd+W: the icon stays,
   and the Dock icon goes. Open it again from the icon and from Applications: the page is where you left it.
4. **Looks like a Mac app.** Switch between light and dark (System Settings → Appearance), in the window and the
   menu bar. Full screen (Ctrl+Cmd+F), and the smallest window. Cmd+comma opens Settings, Cmd+Q quits.
5. **Accessibility.** With Reduce motion and Reduce transparency on (System Settings → Accessibility → Display),
   nothing moves or goes see-through. Turn VoiceOver on (Cmd+F5): it reads the first screen, the buttons and the
   menu bar icon's state in an order that makes sense.
6. **Settings.** Turn "Open at login" on, log out and in again: the icon is by the clock, with no window. Turn it
   off again.
7. **A hand-over.** If you have a project where Claude Code or Codex stopped at a limit, "Finish it" hands it to
   the other one. If not, skip this: nothing here should make you use up a limit.
8. **Copy a report.** If the window ever says something went wrong, it offers Copy a report: paste it into a note.
   It has the versions and the log's last lines, and no name of yours, no folder, no project and no key. Tell us
   if you find one.
9. **Sleep.** With a task running, let the Mac sit for longer than its sleep setting: it stays awake while an
   agent works. Then close the lid for a minute and open it again. Closing the lid puts a Mac to sleep all the
   same (unless it is on power with an outside display), and the agent stops with it. Does the window then say
   where the task stands, and does it carry on, or say how to?
10. **Uninstall.** Settings → Uninstall. The app, its login item, its log and its settings are gone; your projects
    are as they were. A cli-baton you installed before with the terminal line is still there.

Then tell us: what surprised you, what took longer than it should, and the first thing you'd change.
