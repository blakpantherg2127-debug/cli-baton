// A picture of the result in the "done" message (D-272), for a web project that already has Playwright.
//
// cli-baton adds nothing to the project and installs nothing. It runs the project's own Playwright with the
// project's own config, so the config's webServer starts the app and its baseURL says where: one throwaway
// test opens "/" and saves a screenshot. The two files it needs go in .clibaton/screenshot/ (never committed)
// and are removed again. Only in a git repository, only on the relay's own worktree, and only when the
// project's Playwright is already installed there. Any failure means no picture, never a failed relay.
import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const CONFIGS = ["playwright.config.ts", "playwright.config.mts", "playwright.config.js", "playwright.config.mjs", "playwright.config.cjs"];
const CLIS = [["@playwright", "test", "cli.js"], ["playwright", "cli.js"]];

/** The project's Playwright config and its installed command line, or null. */
export function playwrightIn(dir) {
  if (!dir) return null;
  const config = CONFIGS.map((c) => join(dir, c)).find((f) => existsSync(f));
  const cli = CLIS.map((parts) => join(dir, "node_modules", ...parts)).find((f) => existsSync(f));
  return config && cli ? { config, cli } : null;
}

/**
 * Takes the screenshot. Returns { png: Buffer } or { why } when there is none. `run` is runProcess (tests
 * pass their own); `timeoutMs` bounds the whole thing, starting the app included.
 */
export async function screenshotOf(dir, { run, timeoutMs = 180000, env = process.env } = {}) {
  const pw = playwrightIn(dir);
  if (!pw) return { why: "no Playwright in this project" };
  const work = join(dir, ".clibaton", "screenshot");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const out = join(work, "shot.png");
  try {
    const rel = relative(work, pw.config).replace(/\\/g, "/").replace(/\.(?:m|c)?[jt]s$/, ""), base = rel.startsWith(".") ? rel : `./${rel}`;
    writeFileSync(join(work, "shot.spec.ts"), `import { test } from "@playwright/test";\ntest("cli-baton screenshot", async ({ page }) => {\n  await page.goto("/");\n  await page.waitForLoadState("networkidle").catch(() => {});\n  await page.screenshot({ path: ${JSON.stringify(out)} });\n});\n`);
    writeFileSync(join(work, "shot.config.ts"), `import base from ${JSON.stringify(base)};\nconst c: any = (base as any).default ?? base;\nexport default { ...c, testDir: ".", testMatch: "shot.spec.ts", reporter: "line", retries: 0, workers: 1, projects: (c.projects ?? []).slice(0, 1) };\n`);
    const runProcess = run ?? (await import("./process.js")).runProcess;
    const r = await runProcess({ bin: process.execPath, args: [pw.cli, "test", "--config", join(work, "shot.config.ts")], cwd: dir, env: { ...env, CI: "1" }, timeoutMs }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
    if (!existsSync(out)) return { why: r?.code ? "Playwright couldn't open the app" : "no screenshot was saved" };
    const png = readFileSync(out);
    return png.length > 8 && png.subarray(1, 4).toString() === "PNG" ? { png } : { why: "the screenshot isn't a picture" };
  } finally {
    rmSync(work, { recursive: true, force: true });
    try { rmdirSync(join(dir, ".clibaton")); } catch { /* not empty, or was there before: left as it is */ }
  }
}
