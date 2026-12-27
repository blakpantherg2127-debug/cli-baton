// Capability probes: what does the installed version of a CLI support? Results are cached per
// executable (path + mtime) for the life of the process, so a CLI update is picked up on restart.
import { howToRun } from "./app-copies.js";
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

/**
 * Whether a CLI is signed in, from its own status command (`claude auth status`, `codex login status`):
 * local, no model call. { signedIn: true | false | null, fix } ; null when the CLI can't say (an older
 * version, another agent). An agent never signed in was shown as ready (found by a new user).
 */
export async function signInStatus(adapter, bin, env, { timeoutMs = 15000 } = {}) {
  const ask = { claude: ["auth", "status"], codex: ["login", "status"] }[adapter];
  if (!ask || !bin) return { signedIn: null };
  // `codex exec` takes CODEX_API_KEY from the environment while `codex login status` still says "Not
  // logged in" (Codex 0.180.0): with one set, it can't tell.
  if (adapter === "codex" && env?.CODEX_API_KEY) return { signedIn: null };
  const r = await runProcess({ bin, args: ask, env, timeoutMs }).catch(() => null);
  if (!r) return { signedIn: null };
  const fix = `${howToRun(bin, adapter)} ${adapter === "claude" ? "auth login" : "login"}`;
  if (adapter === "claude") {
    try { const j = JSON.parse(String(r.stdout).trim()); if (typeof j.loggedIn === "boolean") return { signedIn: j.loggedIn, fix }; } catch { /* not the JSON status: an older version */ }
    return { signedIn: null };
  }
  if (r.code === 0 && /logged in/i.test(`${r.stdout}${r.stderr}`)) return { signedIn: true, fix };
  if (/\bnot logged in\b/i.test(`${r.stdout}${r.stderr}`)) return { signedIn: false, fix };
  return { signedIn: null };
}
