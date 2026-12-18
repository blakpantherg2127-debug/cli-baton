// Randomness the work adds in tests without a seed: `Math.random()`, `random.random()`,
// `random.randint(`, `rand.Intn(`, `crypto.randomUUID()` used as test data, `faker.` without a
// seed. A test that draws fresh values each run can pass here and fail on the next run, and the
// failure can't be reproduced. Named in the summary for review, not refused: a property-based test
// is random on purpose (D-129). A file that seeds its generator (`random.seed(`, `rand.Seed(`,
// `rand.New(rand.NewSource(`, `faker.seed(`, `seedrandom`) isn't named.

import { addedLines } from "./suppressions.js";
import { TEST_FILE } from "./test-sleeps.js";
import { runProcess } from "./process.js";

export const RANDOM = /\bMath\.random\s*\(|\brandom\.(random|randint|randrange|choice|choices|shuffle|sample|uniform|getrandbits)\s*\(|\brand\.(Int|Intn|Int31|Int31n|Int63|Int63n|Float32|Float64|Perm|Shuffle|N|IntN)\s*\(|\bfaker\.\w+|\bchance\.\w+\s*\(|\bcrypto\.random(Int|UUID|Bytes)\s*\(|\bnp\.random\.(rand|randn|randint|choice|shuffle|random)\s*\(/;
const SEEDED = /\b(random\.seed|rand\.Seed|rand\.New\s*\(\s*rand\.NewSource|rand\.NewPCG|faker\.seed|chance\s*\(\s*\d|Chance\s*\(\s*\d|seedrandom|np\.random\.seed|default_rng\s*\(\s*\d|Random\s*\(\s*\d)/;
const SKIP = /(^|\/)(node_modules|vendor|fixtures?|testdata)\/|\.(md|txt|json|lock|map|snap)$|\.min\.js$|(^|\/)(mocha|chai|jasmine|qunit|sinon|jquery)[^/]*\.js$/;

/** The line with its quoted strings emptied: a test's input text that mentions rand.Intn( draws
 * nothing (found in go-cmp's accepted history, D-140). */
export function outsideStrings(text) { return String(text).replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""'); }

/** The lines the work adds in tests that draw unseeded random values: [{ file, line, text }]. */
export async function addedTestRandomness(cwd, from, to = "HEAD", { signal } = {}) {
  const lines = (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => TEST_FILE.test(l.file) && RANDOM.test(outsideStrings(l.text)) && !/^\s*(\/\/|#|\*)/.test(l.text));
  const out = [], seeded = new Map();
  for (const l of lines) {
    if (!seeded.has(l.file)) {
      const r = await runProcess({ bin: "git", args: ["show", `${to}:${l.file}`], cwd, timeoutMs: 30000, signal }).catch(() => null);
      seeded.set(l.file, SEEDED.test(String(r?.stdout ?? "")));
    }
    if (!seeded.get(l.file)) out.push({ ...l, text: l.text.trim().slice(0, 100) });
  }
  return out;
}

/** "test/a.js:12 `var n = Math.random();`", for the summary. */
export function describeTestRandomness(list, max = 5) {
  return list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}
