// Gemini CLI: prompt on stdin (piped stdin runs it non-interactively), `--output-format json`
// prints { session_id, response, stats, error }. Verified for real on 0.73.0 with API-key auth
// (Google ended CLI sign-in for individual accounts, see D-56). Native resume is off until verified.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError } from "../errors.js";
import { findCli, npmShimTarget } from "../process.js";
import { schemaInstructions, lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { probeCli, helpHas } from "../probe.js";
import { readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";

/**
 * Whether you trusted a folder in Gemini CLI (~/.gemini/trustedFolders.json): itself or a folder above
 * it marked TRUST_FOLDER, or a folder whose parent you trusted with TRUST_PARENT; DO_NOT_TRUST wins.
 */
export function geminiTrusts(folder, env = process.env) {
  let map;
  try { map = JSON.parse(readFileSync(join(env.GEMINI_CLI_HOME || env.HOME || env.USERPROFILE || homedir(), ".gemini", "trustedFolders.json"), "utf8")); } catch { return false; }
  const norm = (p) => resolve(String(p)).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const f = norm(folder);
  const under = (k) => f === k || f.startsWith(`${k}/`);
  const rules = Object.entries(map ?? {}).map(([k, v]) => [norm(k), v]);
  if (rules.some(([k, v]) => v === "DO_NOT_TRUST" && under(k))) return false;
  return rules.some(([k, v]) => (v === "TRUST_FOLDER" && under(k)) || (v === "TRUST_PARENT" && under(norm(dirname(k)))));
}

/** The repository a git worktree belongs to (its main checkout), or null when the folder isn't a linked worktree. */
export function worktreeOrigin(cwd) {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"], { encoding: "utf8", timeout: 10000, windowsHide: true });
  if (r.status !== 0) return null;
  const [common, top] = String(r.stdout).trim().split(/\r?\n/);
  const origin = common ? dirname(common) : null;
  return origin && top && resolve(origin).toLowerCase() !== resolve(top).toLowerCase() ? origin : null;
}

/** What this gemini version supports (from --help and --version; no model calls). */
export async function probeGemini(bin, env) {
  const p = await probeCli(bin, { env });
  const json = helpHas(p.help, "--output-format") && /\bjson\b/.test(p.help);
  const acp = /--acp\b|--experimental-acp\b/.test(p.help);
  return {
    tool: "gemini", version: p.version, versionText: p.versionText,
    drivers: [
      { id: "json", available: json, reason: json ? "headless --output-format json" : "this version has no JSON output" },
      { id: "acp", available: acp, reason: acp ? "Agent Client Protocol (--acp): use adapter \"acp\" with args [\"--acp\"]" : "no ACP mode in this version" }
    ],
    selected: json ? "json" : null,
    // Flags the driver needs on newer versions (verified on 0.73.0).
    promptFlag: helpHas(p.help, "--prompt"),
    skipTrust: helpHas(p.help, "--skip-trust"),
    features: { nativeResume: false, structuredOutput: false, streaming: helpHas(p.help, "stream-json"), quotaSignal: null, agentMode: true, acp }
  };
}

/**
 * When a daily Google quota frees up: the next midnight Pacific time, which is when Google resets
 * per-day limits. Found for real (D-220): "You have exhausted your daily quota on this model" gave a
 * guessed cooldown of about half an hour, so the relay woke up only to hit the same wall again.
 */
export function dailyQuotaReset(message, now = new Date()) {
  if (!/daily quota|quota (?:for|of) (?:the |this )?day|per ?day|requests per day/i.test(String(message ?? ""))) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(now).filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
  const left = ((24 - parts.hour) * 3600 - parts.minute * 60 - parts.second) * 1000;
  return now.getTime() + Math.max(60000, left);
}

export function geminiBin(env) {
  const found = findCli("gemini", { env, envVar: "GEMINI_CLI_BIN" });
  if (found && /\.cmd$/i.test(found)) return npmShimTarget(found) ?? found;
  return found;
}

export function parseGeminiJson(stdout) {
  const s = String(stdout ?? "").trim();
  const start = s.indexOf("{");
  if (start < 0) return null;
  try { return JSON.parse(s.slice(start)); } catch { /* text around the object: below */ }
  // Warnings before it and a stack trace after it (found for real, D-218: the error JSON was printed
  // raw, seven lines, as "gemini exited with code 1: {…"): the object that starts a line and ends one.
  const lines = s.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("{")) continue;
    for (let j = i; j < lines.length; j++) {
      if (!lines[j].startsWith("}")) continue;
      try { return JSON.parse(lines.slice(i, j + 1).join("\n")); } catch { /* not the end yet */ }
    }
  }
  return null;
}

// Gemini CLI exit codes (its FatalError classes). Verified for real on 0.73.0: an unauthenticated
// headless run exits 41 and prints {session_id, error: {type, message, code: 41}} on stderr.
export const GEMINI_EXIT = { 41: "AUTH_REQUIRED", 42: "INVALID_REQUEST", 44: "BACKEND_ERROR", 52: "CONFIG_INVALID", 53: "QUOTA_LIMIT", 55: "CONFIG_INVALID", 130: "CANCELLED" };

/** The error a Gemini headless run reported, from whichever stream it used. */
export function geminiError(r, { hasApiKey = false, origin = null } = {}) {
  const j = parseGeminiJson(r.stdout)?.error ? parseGeminiJson(r.stdout) : parseGeminiJson(r.stderr);
  const err = j?.error;
  if (!err && r.code === 0) return null;
  const code = GEMINI_EXIT[err?.code ?? r.code];
  // Seen for real on 0.73.0: headless runs refuse an untrusted folder (exit 55).
  if (/not running in a trusted directory/i.test(`${r.stderr}\n${r.stdout}`)) {
    return new GatewayError("gemini refused to run in an untrusted folder", { code: "CONFIG_INVALID", hint: origin
      ? `This is a relay's copy of ${origin}. Trust that folder in Gemini once (run \`gemini\` there and choose "Trust folder"), and relays there can use Gemini. cli-baton never trusts a folder you haven't.`
      : "Trust this folder once: run `gemini` here and choose \"Trust folder\". cli-baton never trusts your project folders for you." });
  }
  // Seen for real: the signed-in Google account wins over GEMINI_API_KEY until API-key auth is selected.
  if (/Resource has been exhausted|Status: 429/i.test(`${r.stderr}\n${r.stdout}`) && /cached credentials/i.test(`${r.stderr}\n${r.stdout}`)) {
    return new GatewayError(`gemini: ${lastLines(r.stderr, 2, 300)}`, { code: "QUOTA_LIMIT", hint: "If you meant to use GEMINI_API_KEY: run `gemini`, choose /auth → \"Use Gemini API Key\". Until then the CLI uses your Google sign-in and its quota." });
  }
  // Seen for real (2026-12-14): Google ended Gemini CLI sign-in for individual Google accounts.
  if (/no longer supported for Gemini Code Assist|migrate to the Antigravity/i.test(err?.message ?? r.stderr ?? "")) {
    // Seen for real: with GEMINI_API_KEY set, the CLI still tries the Google sign-in saved earlier.
    const hint = hasApiKey
      ? "Your GEMINI_API_KEY is set, but Gemini CLI is still using the Google sign-in it saved earlier, which Google no longer supports for individual accounts. Switch it once: run `gemini`, type /auth and choose \"Use Gemini API Key\" (or set security.auth.selectedType to \"gemini-api-key\" in ~/.gemini/settings.json)."
      : "Google no longer supports Gemini CLI sign-in for individual accounts. Use the Gemini CLI with your own GEMINI_API_KEY (then /auth → \"Use Gemini API Key\"), a Google Cloud project via GOOGLE_CLOUD_PROJECT, the gemini-api adapter directly, or agy (Antigravity).";
    return new GatewayError(`gemini: ${err?.message ?? "Google sign-in is no longer supported for this account"}`, { code: "AUTH_REQUIRED", hint });
  }
  const message = err ? `gemini: ${err.message ?? JSON.stringify(err)}` : `gemini exited with code ${r.code}: ${lastLines(`${r.stderr}\n${r.stdout}`)}`;
  return new GatewayError(message, code ? { code } : {});
}

/**
 * Out of quota, Gemini CLI asks again up to ten times with growing pauses, and says so on stderr: a
 * check sat there until its 5 minutes were up (found for real, D-231). A prompt is stopped at the third
 * refusal in a row, about 15 seconds in. An agent turn may have work under way and a per-minute limit
 * clears by itself, so it gets until the sixth, past a minute. Overload (5xx) is left to Gemini.
 */
export function geminiQuotaLoop(stderr, { attempts = 3 } = {}) {
  const tries = [...String(stderr).matchAll(/^Attempt (\d+) failed(?: with (?:status )?429\b|: [^\n]*(?:quota|rate.?limit|exhausted))[^\n]*/gim)];
  const last = tries.at(-1);
  if (!last || Number(last[1]) < attempts) return null;
  const said = [...stderr.matchAll(/"message"\s*:\s*"([^"\\]{1,300})/g)].at(-1)?.[1] ?? last[0];
  return new GatewayError(`gemini: out of quota, still refused on attempt ${last[1]}: ${said.slice(0, 300)}`, { code: "QUOTA_LIMIT" });
}

export default defineAdapter({
  id: "gemini-cli",
  kind: "cli",
  parseReset: dailyQuotaReset,
  capabilities() {
    return { contextWindow: 1000000, maxOutput: 65536, structuredOutput: "prompt", nativeResume: false, streaming: false, agentMode: true, tokenFamily: "gemini", cost: { billing: "subscription" }, quotaScope: "provider" };
  },
  async probe(ctx, target = {}) {
    const bin = target.bin ?? geminiBin(ctx.env);
    if (!bin) return { tool: "gemini", installed: false, reason: "gemini not found on PATH (npm i -g @google/gemini-cli, or set GEMINI_CLI_BIN)" };
    return { installed: true, bin, ...(await probeGemini(bin, ctx.env)) };
  },
  async detect(ctx) {
    const bin = geminiBin(ctx.env);
    if (!bin) return [];
    return [{ id: "gemini-cli", model: envOf(ctx, "GEMINI_CLI_MODEL") ?? null, tier: "best", adapter: "gemini-cli", provider: "google-cli", bin, tags: ["long-context"] }];
  },
  async invoke(req, ctx) {
    if (envOf(ctx, "GEMINI_API_KEY") && !req.target.allowApiKey && req.target.loginOnly) {
      throw new GatewayError("GEMINI_API_KEY is set, so the gemini CLI would use the API key instead of your Google login", { code: "API_KEY_CONFLICT" });
    }
    const bin = req.target.bin ?? geminiBin(ctx.env);
    if (!bin) throw new GatewayError("gemini CLI not found", { code: "CLI_NOT_FOUND" });
    const probe = await probeGemini(bin, ctx.env).catch(() => ({}));
    const args = ["--output-format", "json"];
    // 0.73+: headless is -p; the prompt itself goes on stdin (-p "" appends nothing).
    if (probe.promptFlag) args.push("-p", "");
    // Plain prompts run in cli-baton's own empty work folder, which is safe to trust for the run.
    // Agent mode runs in your project: the folder's trust stays your decision.
    // A relay works in a git worktree, a new folder Gemini has never seen (D-216, found for real: Gemini
    // refused every relay turn). It inherits your decision about the repository it was made from.
    const origin = req.mode === "agent" && probe.skipTrust ? worktreeOrigin(req.cwd) : null;
    if (probe.skipTrust && (req.mode !== "agent" || (origin && geminiTrusts(origin, ctx.env)))) args.push("--skip-trust");
    if (req.target.model) args.push("-m", req.target.model);
    if (req.mode !== "agent") args.push("--approval-mode", "default", "-e", "none");
    else if (req.allowEdits) args.push("--approval-mode", req.fullAccess ? "yolo" : "auto_edit");
    for (const a of req.target.extraArgs ?? []) args.push(a);
    let prompt = req.prompt;
    if (req.schema) prompt += `\n\n${schemaInstructions(req.schema)}`;
    const r = await ctx.spawn({ bin, args, stdin: prompt, cwd: req.mode === "agent" ? req.cwd : ctx.workDir, stopOn: (stderr) => geminiQuotaLoop(stderr, { attempts: req.mode === "agent" ? 6 : 3 }) });
    const j = parseGeminiJson(r.stdout);
    const failure = geminiError(r, { hasApiKey: Boolean(envOf(ctx, "GEMINI_API_KEY")), origin });
    if (failure) throw failure;
    if (!j) throw new GatewayError(`gemini printed output that is not JSON: ${lastLines(r.stdout, 3, 300)}`, { code: "BAD_JSON" });
    const text = String(j.response ?? "").trim();
    if (!text) throw new GatewayError("gemini returned an empty response", { code: "EMPTY_OUTPUT" });
    const models = j.stats?.models ? Object.values(j.stats.models) : [];
    const tok = models.reduce((a, m) => ({ input: a.input + Number(m?.tokens?.prompt ?? 0), output: a.output + Number(m?.tokens?.candidates ?? 0) }), { input: 0, output: 0 });
    return { text, usage: { input: tok.input || estimateTokens(prompt, "gemini"), output: tok.output || estimateTokens(text, "gemini") }, model: Object.keys(j.stats?.models ?? {})[0] ?? req.target.model };
  }
});
