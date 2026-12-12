// Capability probes: what does the installed version of a CLI support? Results are cached per
// executable (path + mtime) for the life of the process, so a CLI update is picked up on restart.
import { statSync } from "node:fs";
import { runProcess } from "./process.js";

const cache = new Map();

export function clearProbeCache() { cache.clear(); }

/** Runs `<bin> --version` and `<bin> <helpArgs>` once and returns { version, help, ok }. */
export async function probeCli(bin, { env, helpArgs = ["--help"], versionArgs = ["--version"], timeoutMs = 20000 } = {}) {
  let key = `${bin}|${helpArgs.join(" ")}|${versionArgs.join(" ")}`;
  try { key += `|${statSync(bin).mtimeMs}`; } catch { /* PATH name or JS entry */ }
  if (cache.has(key)) return cache.get(key);
  const p = (async () => {
    const run = (args) => runProcess({ bin, args, env, timeoutMs }).then((r) => `${r.stdout}\n${r.stderr}`, () => "");
    const [v, help] = await Promise.all([run(versionArgs), run(helpArgs)]);
    const m = v.match(/(\d+\.\d+\.\d+(?:[-.][\w.]+)?)/);
    return { version: m ? m[1] : null, versionText: v.trim().split("\n")[0]?.slice(0, 120) ?? "", help, ok: Boolean(m || help.trim()) };
  })();
  cache.set(key, p);
  return p;
}

/** Semver-ish comparison; unknown parts compare as 0. */
export function versionAtLeast(version, min) {
  if (!version) return false;
  const a = version.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); }
  return true;
}

export const helpHas = (help, ...needles) => needles.every((n) => help.includes(n));
