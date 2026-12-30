// What a test command is (D-170, D-364), with no Node import, so the app's page can load it as it is.
/** A command that runs tests (not a linter, a build or an install). */
export const TEST = /\b(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?test\b|\bnpx\s+(?:jest|vitest|mocha|ava|playwright\s+test)\b|\b(?:vitest|jest|mocha)\b|\bnode\s+--test\b|\bpytest\b|\b-m\s+(?:pytest|unittest)\b|\btox\b|\bnox\b|\bgo\s+test\b|\bcargo\s+(?:test|nextest)\b|\bmake\s+(?:test|check)\b|\bdotnet\s+test\b|\bmvn\w*\s+(?:-\S+\s+)*test\b|\bgradlew?\w*\s+test\b|\brspec\b|\bbundle\s+exec\s+(?:rspec|rake\s+test)\b|\bphpunit\b/;
/** Never a check: it waits for changes, or asks for input. */
export const INTERACTIVE = /(?:^|\s)(?:--watch|-w|--ui|--interactive)(?=\s|=|$)|(?:^|\s)watch(?=\s|$)/;

/**
 * The steps of a command line an agent ran, as separate commands: split on newlines, &&, || and ;
 * outside quotes, with heredoc bodies left out. Found for real: agents run
 * `cd "<project>" && node --test test/cal.test.js; echo ---; cat src/cal.js`, never the test alone.
 */
export function commandSteps(raw) {
  const text = String(raw ?? "");
  const steps = [];
  let cur = "", quote = null, heredoc = null;
  const lines = text.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (heredoc) { if (line.trim() === heredoc) heredoc = null; continue; }
    const h = /<<-?\s*['"]?(\w+)['"]?/.exec(line);
    for (let i = 0; i < line.length; i++) {
      const ch = line[i], two = line.slice(i, i + 2);
      if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
      if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
      if (two === "&&" || two === "||") { steps.push(cur); cur = ""; i++; continue; }
      if (ch === ";") { steps.push(cur); cur = ""; continue; }
      cur += ch;
    }
    if (!quote) { steps.push(cur); cur = ""; }
    if (h) heredoc = h[1];
  }
  if (cur) steps.push(cur);
  return steps.map((x) => x.trim()).filter(Boolean);
}

/**
 * Whether a command an agent ran runs tests (D-364): one of its steps is a test command, or it is the relay's own
 * check. `cat notes.md` or `grep Tests` that print a count are not.
 */
export function runsTests(command, verify = null) {
  const c = String(command ?? "").trim(), v = String(verify ?? "").trim();
  if (!c) return false;
  const steps = commandSteps(c);
  if (v && (c === v || steps.includes(v))) return true;
  return steps.some((s) => TEST.test(s) && !INTERACTIVE.test(s));
}
