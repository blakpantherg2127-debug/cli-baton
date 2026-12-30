#!/usr/bin/env node
// Tries to make Keep it and Undo it lose something (D-367): random small repositories and situations, each fixed by
// its seed. `node scripts/keep-fuzz.mjs [--seed 1] [--count 2000] [--minutes 5]`; a failure prints its seed, what
// happened in it and where its folder was left, and the run exits 1. `--seed N --count 1` repeats one case.
import { runCase } from "../test/support/keep-fuzz.js";

const arg = (name, d) => { const i = process.argv.indexOf(name); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const first = arg("--seed", 1), count = arg("--count", Infinity), minutes = arg("--minutes", count === Infinity ? 5 : Infinity);
const until = Date.now() + minutes * 60000;
let ran = 0, failed = 0;
for (let seed = first; ran < count && Date.now() < until; seed++, ran++) {
  const r = await runCase(seed);
  if (r.ok) continue;
  failed++;
  console.log(`\n✗ seed ${seed} (node scripts/keep-fuzz.mjs --seed ${seed} --count 1)`);
  for (const s of r.story) console.log(`    ${s}`);
  for (const p of r.problems) console.log(`  ! ${p}`);
  console.log(`  folder: ${r.dir}`);
  if (failed >= 5) break;
}
console.log(`\n${ran} cases from seed ${first}, ${failed} failed.`);
process.exit(failed ? 1 : 0);
