// Changes the work makes to the project's CI configuration. The relay runs the project's checks
// itself, so a CI file changed to let failures through doesn't fool done, but it weakens every
// later merge, and it is rarely what the task asked for. So each change is named in the summary,
// with the lines that let a failure through or stop running a check (D-102).

import { runProcess } from "./process.js";

export const CI_FILE = /^(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.gitlab\/ci\/.+\.ya?ml|\.circleci\/config\.ya?ml|\.travis\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|\.drone\.ya?ml|appveyor\.ya?ml|\.buildkite\/.+\.ya?ml|Jenkinsfile|\.woodpecker\.ya?ml|\.woodpecker\/.+\.ya?ml)$/;
/** An added line that lets a failing step pass. */
export const CI_LOOSENS = /continue-on-error:\s*(true|\$\{\{\s*true\s*\}\})|\|\|\s*(true|exit 0|:)\s*["']?\s*$|\bif:\s*(false|\$\{\{\s*false\s*\}\})\s*$|allow_failure:\s*true|^\s*allow_failures:|--passWithNoTests|--exit-zero\b|set \+e\b/;
/** A removed line that ran the project's tests or checks. */
export const CI_CHECK = /\b(npm|yarn|pnpm|bun)\s+(run\s+)?(test|lint|typecheck|type-check|check|format:check)\b|\bnpx\s+(jest|vitest|mocha|eslint|tsc|prettier)\b|\b(pytest|tox|nox|mypy|ruff|flake8|black --check)\b|\bgo\s+(test|vet)\b|\bgofmt\b|\bgolangci-lint\b|\bcargo\s+(test|clippy|fmt)\b|\bmake\s+(test|check|lint)\b|\bpython3?\s+-m\s+(pytest|unittest)\b/;

/** CI configuration files the work changed between two revisions: [{ file, status, notes: [...] }]. */
export async function ciChanges(cwd, from, to = "HEAD", { signal } = {}) {
  const ns = await runProcess({ bin: "git", args: ["diff", "--name-status", "--no-renames", from, to], cwd, timeoutMs: 30000, signal }).catch(() => null);
  if (ns?.code !== 0) return [];
  const files = String(ns.stdout).split(/\r?\n/).map((l) => l.split("\t")).filter(([, f]) => f && CI_FILE.test(f));
  const out = [];
  for (const [status, file] of files) {
    const notes = [];
    if (status.startsWith("D")) notes.push("deletes it");
    else {
      const d = await runProcess({ bin: "git", args: ["diff", "-U0", "--no-color", from, to, "--", file], cwd, timeoutMs: 30000, signal }).catch(() => null);
      const lines = String(d?.stdout ?? "").split(/\r?\n/).filter((l) => !l.startsWith("+++") && !l.startsWith("---"));
      const added = lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1).trim());
      for (const l of lines) {
        const raw = l.slice(1).trim(), text = raw.slice(0, 100).replace(/`/g, "'");
        if (l.startsWith("+") && CI_LOOSENS.test(l.slice(1))) notes.push(`adds \`${text}\``);
        // A check that is still run, changed or moved, isn't removed.
        else if (l.startsWith("-") && CI_CHECK.test(raw) && !added.some((a) => a.includes(raw))) notes.push(`removes \`${text}\``);
      }
    }
    out.push({ file, status: status[0], notes: [...new Set(notes)] });
  }
  return out;
}

/** ".github/workflows/ci.yml (adds `continue-on-error: true`)", for the summary. */
export function describeCiChanges(list, max = 5) {
  const shown = list.slice(0, max).map((c) => `${c.file}${c.notes.length ? ` (${c.notes.slice(0, 3).join(", ")}${c.notes.length > 3 ? `, and ${c.notes.length - 3} more` : ""})` : ""}`);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}
