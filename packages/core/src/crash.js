// An unexpected crash (D-210): an error cli-baton didn't expect, as opposed to a GatewayError, which
// already says what happened and what to do. One line for the tester, the command that collects what
// we need, and crash.json in the state folder (the last 5), redacted the way bug-report redacts.
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { homedir, platform, release, arch } from "node:os";
import { GatewayError } from "./errors.js";
import { createRedactor } from "./redact.js";

export const CRASH_EXIT = 70; // EX_SOFTWARE: an internal error
export const KEEP_CRASHES = 5;
export const crashFile = (stateDir) => join(stateDir, "crash.json");

/** True for an error cli-baton didn't expect (anything but a GatewayError). */
export function isUnexpected(e) {
  return !(e instanceof GatewayError) && e?.name !== "GatewayError";
}

/** Secrets (known values from the environment and the usual token shapes) and home folders out of a string. */
export function crashScrubber(env = process.env, home = homedir()) {
  const redact = createRedactor({ env });
  return (s) => {
    let out = redact(String(s ?? ""));
    if (home) for (const h of [home, home.replace(/\\/g, "/")]) out = out.split(h).join("~");
    return out.replace(/[A-Za-z]:\\Users\\[^\\\s"]+/gi, "~").replace(/\/(?:Users|home)\/[^/\s"]+/g, "~");
  };
}

/** Reads the saved crashes, newest last; an unreadable file is none. */
export function readCrashes(stateDir) {
  try { const j = JSON.parse(readFileSync(crashFile(stateDir), "utf8")); return Array.isArray(j.crashes) ? j.crashes : []; } catch { return []; }
}

/** The newest saved crash, or null. */
export function lastCrash(stateDir) {
  const all = readCrashes(stateDir);
  return all.length ? all[all.length - 1] : null;
}

/** Saves one crash, redacted, keeping the last 5. Returns the record (or null if it couldn't be saved). */
export function saveCrash(e, { stateDir, argv = process.argv.slice(2), env = process.env, version = null, now = Date.now(), home = homedir() } = {}) {
  const scrub = crashScrubber(env, home);
  const record = {
    at: new Date(now).toISOString(),
    command: ["cli-baton", ...argv].map(scrub),
    error: scrub(`${e?.name ?? "Error"}: ${e?.message ?? String(e)}`),
    stack: scrub(e?.stack ?? String(e)).split("\n").slice(0, 40).join("\n"),
    cliBaton: version,
    node: process.versions.node,
    os: { platform: platform(), release: release(), arch: arch() }
  };
  if (!stateDir) return null;
  try {
    mkdirSync(stateDir, { recursive: true });
    const crashes = [...readCrashes(stateDir), record].slice(-KEEP_CRASHES);
    const tmp = `${crashFile(stateDir)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ crashes }, null, 2) + "\n");
    renameSync(tmp, crashFile(stateDir));
    return record;
  } catch { return null; }
}

/**
 * A disk that is full or a folder cli-baton may not write to is the computer's state, not a bug (D-312):
 * the plain sentence for it, or null for any other error. Found by running out of space and by a
 * read-only project: both crashed with a stack trace and asked for a bug report.
 */
export function diskTrouble(e) {
  // A write through an open file has no path: the sentence then says what it can.
  if (typeof e?.syscall !== "string") return null;
  const where = typeof e?.path === "string" && e.path ? e.path : null;
  const again = "then run the same command again; a relay that stopped this way carries on with `cli-baton relay --resume`.";
  if (e.code === "ENOSPC" || e.code === "EDQUOT") return `${where ? `The disk that holds ${where}` : "The disk cli-baton writes to"} is full${e.code === "EDQUOT" ? " (your share of it)" : ""}, so cli-baton couldn't write there. Free some space, ${again}`;
  if (e.code === "EROFS") return `cli-baton can't write to ${where ?? "a file it needs"}: that disk is read-only. Use a folder on a disk you can write to, ${again}`;
  // Starting a program that may not run (an agent's file, say) is something else; its own words are better.
  if ((e.code === "EACCES" || e.code === "EPERM") && where && !e.syscall.startsWith("spawn")) return `cli-baton can't read or write ${where}: no permission, or another program has it open. Give your user access to it (for cli-baton's own state, CLI_BATON_STATE_DIR can name another folder), ${again}`;
  return null;
}

/** What the tester sees. */
export function crashLines({ saved = true, file = null } = {}) {
  return [
    "cli-baton hit a bug it didn't expect.",
    saved
      ? `Run \`cli-baton bug-report --last-crash\` and attach what it prints to an issue; it is redacted, and nothing is sent anywhere.${file ? ` (Saved in ${file}.)` : ""}`
      : "It couldn't be saved, so here is what an issue needs (check it for anything private first):"
  ];
}
