// The `cli-baton …` commands a doc shows, and what in them the CLI's help doesn't back. Shared by the
// tests that keep README.md and docs/QUICKSTART.md honest.

/** `cli-baton <rest>` from fenced code (bash, sh, powershell) and from inline code, comments cut. */
export function docCommands(md) {
  const out = [];
  for (const block of md.matchAll(/```(?:bash|sh|powershell|console)?\n([\s\S]*?)```/g)) {
    for (const line of block[1].split("\n")) {
      const m = /(?:^|[\s;|&])(?:npx (?:-y )?)?cli-baton\s+([^#]*)/.exec(line.replace(/\s+#.*$/, ""));
      if (m) out.push(m[1].trim());
    }
  }
  for (const m of md.matchAll(/`(?:npx (?:-y )?)?cli-baton ([^`]+)`/g)) out.push(m[1].trim());
  return out.filter(Boolean);
}

/** Unknown commands, and options neither `help all` nor the command's own help mentions. */
export function docProblems(md, all, subHelpOf) {
  const subHelp = new Map();
  const problems = [];
  for (const c of docCommands(md)) {
    const sub = c.split(/\s+/)[0];
    if (!new RegExp(`^\\s+${sub.replace(/[-]/g, "\\-")}(?:\\s|$)`, "m").test(all)) { problems.push(`no command "${sub}" in help all (cli-baton ${c})`); continue; }
    if (!subHelp.has(sub)) subHelp.set(sub, subHelpOf(sub));
    for (const word of c.split(/\s+/).filter((w) => w.startsWith("--"))) {
      const flag = word.replace(/[=,.;:)\]]+.*$/, "");
      if (!all.includes(flag) && !subHelp.get(sub).includes(flag)) problems.push(`no option ${flag} for "${sub}" in its help (cli-baton ${c})`);
    }
  }
  return problems;
}
