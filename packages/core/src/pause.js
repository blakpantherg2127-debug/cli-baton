// `cli-baton pause`: everything stops, with its work saved, and nothing starts until `cli-baton resume` (D-256).
//
// A file in the shared state folder says so. Every relay and queue looks for it and stops as it does
// for Ctrl-C; the watcher keeps watching but starts nothing. No process is ended from outside, so a
// relay always gets to stop its agent and save its state. It lasts across a restart of the computer.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const pauseFile = (dir) => join(dir, "paused.json");

/** When cli-baton was paused (ms), or null when it isn't. */
export function pausedSince(dir) {
  if (!dir || !existsSync(pauseFile(dir))) return null;
  // Unreadable (being written right now, or damaged): still a pause, since nobody lifted it.
  try { return Number(JSON.parse(readFileSync(pauseFile(dir), "utf8")).at) || Date.now(); } catch { return Date.now(); }
}

/** Pauses cli-baton. Returns since when. */
export function pause(dir) {
  const since = pausedSince(dir);
  if (since) return since;
  const at = Date.now();
  mkdirSync(dir, { recursive: true });
  writeFileSync(pauseFile(dir), JSON.stringify({ at }));
  return at;
}

/** Lifts the pause. Returns whether there was one. */
export function unpause(dir) {
  const was = pausedSince(dir) != null;
  rmSync(pauseFile(dir), { force: true });
  return was;
}

/** Calls `then` once, as soon as cli-baton is paused. It doesn't keep the process alive. */
export function onPause(dir, then, { everyMs = 1000 } = {}) {
  const timer = setInterval(() => { if (pausedSince(dir)) { clearInterval(timer); then(); } }, everyMs);
  timer.unref?.();
  return { close: () => clearInterval(timer) };
}
