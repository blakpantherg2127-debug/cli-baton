// Catching an argument the shell split in two (found for real, D-152). Windows PowerShell 5.1 drops
// the double quotes inside a single-quoted argument when it starts a program, so
//   --verify 'npx vitest run -t "^(?!slow tests)"'
// reaches cli-baton as `--verify "npx vitest run -t ^(?!slow"` plus the stray words `tests)"`, which
// used to be joined onto the goal: the relay then ran a command that could never pass.

const COMMAND_FLAGS = ["--verify", "--check", "--hidden-check", "--setup"];

/** Whether brackets or quotes in a command are left open. */
export function unbalanced(cmd) {
  const s = String(cmd ?? "");
  const n = (re) => (s.match(re) ?? []).length;
  return n(/\(/g) !== n(/\)/g) || n(/\[/g) !== n(/\]/g) || n(/\{/g) !== n(/\}/g) || n(/"/g) % 2 === 1;
}

/**
 * A message when the arguments look split by the shell, else null: a command option whose value
 * leaves a bracket or quote open, or words after the options when the goal was already given
 * before them. `valueFlags` are the options that take a value.
 */
export function splitArgumentProblem(rest, valueFlags) {
  const isValue = (i) => i > 0 && rest[i - 1].startsWith("--") && valueFlags.includes(rest[i - 1]);
  const firstOpt = rest.findIndex((a) => a.startsWith("--"));
  const words = rest.map((a, i) => ({ a, i })).filter(({ a, i }) => !a.startsWith("--") && !isValue(i));
  const before = words.filter(({ i }) => firstOpt < 0 || i < firstOpt);
  const strays = firstOpt < 0 || !before.length ? [] : words.filter(({ i }) => i > firstOpt).map(({ a }) => a);
  const cut = rest.flatMap((a, i) => (COMMAND_FLAGS.includes(a) && rest[i + 1] && unbalanced(rest[i + 1]) ? [`${a} \`${rest[i + 1]}\``] : []));
  if (!strays.length && !cut.length) return null;
  const what = [cut.length ? `${cut.join(" and ")} leaves a bracket or quote open` : null, strays.length ? `\`${strays.join(" ")}\` came after the options, apart from the goal` : null].filter(Boolean).join(", and ");
  return `The arguments look split by your shell: ${what}.
Windows PowerShell 5.1 drops the double quotes inside a single-quoted argument. Use PowerShell 7 (pwsh), write inner quotes as \\", or put the command in a script (for example an npm script) and pass that. Nothing was started.`;
}
