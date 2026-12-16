// How to tell the user to run cli-baton again, the way they started it. `npx cli-baton` is right
// for npx and for a project-local install; a global install (`npm install -g`) is just
// `cli-baton`, and npx would look it up on the registry instead. Pure string checks, no I/O.
import { resolve, sep } from "node:path";

/** @param {string} [entry] the script node ran (process.argv[1]) @param {string} [cwd] */
export function selfCommand(entry = process.argv[1], cwd = process.cwd()) {
  const e = resolve(String(entry ?? "")).replace(/[\\/]+/g, sep);
  if (!/[\\/]cli-baton(?:[\\/]bin[\\/]cli-baton\.js|\.cmd|\.ps1)?$/i.test(e) && !/[\\/]bin[\\/]cli-baton(\.js)?$/i.test(e)) return "npx cli-baton"; // a library user
  if (/[\\/]_npx[\\/]/i.test(e)) return "npx cli-baton";
  const local = resolve(cwd, "node_modules") + sep;
  if (e.toLowerCase().startsWith(local.toLowerCase())) return "npx cli-baton";
  return "cli-baton";
}

export const SELF = selfCommand();
