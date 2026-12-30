#!/usr/bin/env node
// The pictures in the README and the release notes, from the app's own screens (shoot.mjs): run shoot.mjs, then
// this, on a computer with Edge or Chromium, after `npm ci` in scripts/app-screens:
// `node scripts/app-screens/docs-pictures.mjs [screens folder]` (with no folder it runs shoot.mjs first).
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const from = process.argv[2] ?? join(tmpdir(), "app-screens"), to = join(root, "docs", "assets", "app");
// Each picture the words show, and the screen it comes from.
const PICTURES = {
  "first-start.png": "night--first-noon.png",
  "home-working.png": "night--running-night.png",
  "review-file.png": "night--needs-you-morning--finished--file.png",
  "kept.png": "night--kept-morning--finished.png",
  "not-this-way.png": "night--tests-changed--words.png",
  "phone-setup.png": "night--running-night--settings--phone-asking.png"
};
if (!process.argv[2] && !existsSync(join(from, Object.values(PICTURES)[0]))) {
  const r = spawnSync(process.execPath, [join(root, "scripts", "app-screens", "shoot.mjs"), from], { stdio: "inherit" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
mkdirSync(to, { recursive: true });
for (const [name, screen] of Object.entries(PICTURES)) {
  if (!existsSync(join(from, screen))) { console.error(`${screen} isn't in ${from}`); process.exit(1); }
  copyFileSync(join(from, screen), join(to, name));
  console.log(`docs/assets/app/${name}  ←  ${screen}`);
}
