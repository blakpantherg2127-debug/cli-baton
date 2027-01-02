#!/usr/bin/env node
// Reads the Mac app's smoke test report (D-388) and fails with what a person would see wrong:
//   node scripts/mac-smoke-check.mjs <smoke.json> [--reopen | --return]
// - it showed its first screen;
// - the page keeps the see-through title bar's height free: nothing on it starts above that line, so nothing is
//   under the window's three buttons;
// - on the welcome page, nothing of the next row shows under the buttons (WebKit keeps a sticky row a little
//   above the scroller's edge, and the paper's 14px shadow has to cover that gap);
// - with --return: minimized, and hidden with Cmd+H, long enough for the page to be let go, it comes back where it was.
// - with --reopen: closing the window hides it, and opening it from the menu bar and from the Dock brings the
//   page back where it was (Settings).
import { readFileSync } from "node:fs";

const [file, ...flags] = process.argv.slice(2);
const r = JSON.parse(readFileSync(file, "utf8"));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "✓" : "✗"} ${what}`); if (!ok) failed++; };
const l = r.layout ?? {};
check(r.ok, `it showed its first screen (${r.mood}, ${Math.round(r.timings?.firstState ?? 0)} ms)`);
check(Math.abs((l.winTop ?? -1) - Math.ceil(r.titleBar ?? 0)) <= 1, `the page keeps ${l.winTop}px free for a title bar of ${r.titleBar}px`);
if (l.topmost != null) check(l.topmost >= l.winTop, `nothing on the page starts under the window's buttons (the topmost part starts at ${l.topmost}px)`);
if (l.underActs != null) check(l.underActs <= 14, `under the welcome page's buttons, ${l.underActs}px of the sheet could show a row, within the 14px the buttons' paper covers`);
if (flags.includes("--reopen")) {
  check(r.hiddenAfterClose === true, "closing the window hides it, and cli-baton stays in the menu bar");
  check(r.pageAfterMenuBar === "settings", `opened again from the menu bar, the page is where it was (${r.pageAfterMenuBar || "nothing"})`);
  check(r.pageAfterDock === "settings", `opened again from the Dock, the page is where it was (${r.pageAfterDock || "nothing"})`);
}
if (flags.includes("--return")) {
  console.log(JSON.stringify({ letGoWhileMinimized: r.letGoWhileMinimized, pendingGo: r.pendingGo, pageAfterDock: r.pageAfterDock, pageAfterDockSeen: r.pageAfterDockSeen, letGoWhileHidden: r.letGoWhileHidden, pageAfterUnhide: r.pageAfterUnhide, pageAfterUnhideSeen: r.pageAfterUnhideSeen }));
  check(r.letGoWhileMinimized === true && r.pageAfterDock === "agents", `minimized long enough to let the page go, then opened from the Dock, it is back on Agents (${r.pageAfterDock || "nothing"})`);
  check(r.letGoWhileHidden === true && r.pageAfterUnhide === "agents", `hidden with Cmd+H long enough to let the page go, then shown again, it is back on Agents (${r.pageAfterUnhide || "nothing"})`);
}
process.exit(failed ? 1 : 0);
