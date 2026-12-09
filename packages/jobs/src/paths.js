// Where the job runner keeps its state: CLI_BATON_JOBS_DIR, else ./.clibaton/jobs.
import { dirname, join, resolve } from "node:path";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function dataDir() {
  const dir = resolve(process.env.CLI_BATON_JOBS_DIR || join(process.cwd(), ".clibaton", "jobs"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function dataPath(...parts) {
  const p = join(dataDir(), ...parts);
  mkdirSync(dirname(p), { recursive: true });
  return p;
}
