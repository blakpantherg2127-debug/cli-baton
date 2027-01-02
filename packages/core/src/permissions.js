// Whether each CLI can run in auto mode (D-188). Auto (D-184) needs a recent Claude Code, whose
// `--permission-mode` takes "auto", and a recent Codex, whose `exec` has `--approve-for-me` (cli-baton
// sets the same thing as config). An older CLI would reject the flag or the config and fail the turn,
// so it runs with safe permissions instead, and cli-baton says so.

/** Whether Claude Code's --help offers "auto" for --permission-mode; null when the help wasn't read. */
export function claudeHasAuto(help) {
  const h = String(help ?? "");
  if (!h.trim()) return null;
  const i = h.indexOf("--permission-mode");
  if (i < 0) return false;
  // The option's own text: up to the next option line ("  --x" or "  -x").
  const rest = h.slice(i + "--permission-mode".length);
  const end = rest.search(/\n\s*-/);
  return /\bauto\b/.test(end < 0 ? rest : rest.slice(0, end));
}

/** Whether `codex exec --help` lists --approve-for-me; null when the help wasn't read. */
export function codexHasAuto(execHelp) {
  const h = String(execHelp ?? "");
  if (!h.trim()) return null;
  return h.includes("--approve-for-me");
}

/** Whether Antigravity's --help offers "auto" for --mode (1.6.7 does); null when the help wasn't read. */
export function agyHasAuto(help) {
  const h = String(help ?? "");
  if (!h.trim()) return null;
  return /\bauto\b/.test(h.match(/^\s*--mode\s.*$/m)?.[0] ?? "");
}

/** The CLIs that have an auto mode of their own. Others run auto as safe (D-184). */
export const AUTO_CLIS = new Set(["claude", "codex", "agy"]);

/**
 * What an editing turn on `adapter` really runs with, given the mode asked for and whether the
 * installed CLI supports auto (true, false, or null when unknown).
 * @returns {{ mode: "auto"|"full"|"safe", label: string, fellBack: boolean }}
 */
export function effectivePermissions(requested, adapter, autoMode) {
  if (requested === "full") return { mode: "full", label: "full", fellBack: false };
  if (requested === "safe") return { mode: "safe", label: "safe", fellBack: false };
  if (!AUTO_CLIS.has(adapter)) return { mode: "safe", label: "safe", fellBack: false };
  // Unknown (the help couldn't be read): ask for auto, as before; the CLI says if it can't.
  if (autoMode === false) return { mode: "safe", label: "auto → safe: CLI too old", fellBack: true };
  return { mode: "auto", label: "auto", fellBack: false };
}

const NAMES = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };

/** One line for the relay's start when a CLI is too old for auto mode, or "". */
export function fallbackLine(rows) {
  const old = [...new Map((rows ?? []).filter((r) => r.fellBack).map((r) => [r.adapter, r])).values()];
  if (!old.length) return "";
  const names = old.map((r) => `${NAMES[r.adapter] ?? r.adapter}${r.version ? ` ${r.version}` : ""}`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `${list} ${old.length > 1 ? "are" : "is"} too old for auto mode, so ${old.length > 1 ? "they run" : "it runs"} with safe permissions (edits, the project's tests and read-only git). Update ${old.length > 1 ? "them" : "it"} to get auto mode.\n`;
}
