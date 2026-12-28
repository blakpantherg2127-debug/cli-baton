// Free usage readings (D-318): what Claude Code and Antigravity say about their own limits, asked
// without a prompt, so no tokens are spent.
//
//   Claude Code  `claude -p --input-format stream-json --output-format stream-json …` with no prompt:
//                the control requests `initialize`, then `get_usage`, answered with rate_limits.five_hour
//                and seven_day (utilization 0-100, resets_at). Experimental in Claude Code: when it fails,
//                the reading is unknown. cli-baton never reads the login token or any sign-in file.
//   Antigravity  `agy usage --json` (agy 1.5.22 or newer): command.data.groups[].buckets[] with window,
//                remaining_fraction (1 = unused) and reset_time. Each group is a separate limit, so a
//                model is judged by its own group only.
//
// Snapshot, as in quota.js: { provider, source, at, allowed: false|null, windows: [{ name, usedPercent, resetsAt, windowMins, group? }] }
import { startProcess } from "./process.js";

const CLAUDE_ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}'];
// Not needed for a reading, and slow or noticeable every five minutes: claude.ai's connectors and an open editor.
const QUIET = { ENABLE_CLAUDEAI_MCP_SERVERS: "false", CLAUDE_CODE_AUTO_CONNECT_IDE: "0", CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1" };
const CLAUDE_WINDOWS = ["five_hour", "seven_day"]; // a limit of one model only (Opus's week) is not the agent's limit
export const AGY_USAGE_MIN = "1.5.22";

/** A time as Claude Code or agy writes it (seconds, milliseconds or ISO text) → milliseconds, or null. */
export function toMs(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number" || /^\d+(\.\d+)?$/.test(String(v))) { const n = Number(v); return n > 0 ? (n < 1e12 ? Math.round(n * 1000) : Math.round(n)) : null; }
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

/** The answer to `get_usage` → a snapshot, or null when it holds no reading. */
export function claudeUsageSnapshot(resp, { now = Date.now() } = {}) {
  const rl = resp?.rate_limits ?? resp?.rateLimits;
  if (!rl || typeof rl !== "object") return null;
  const windows = [];
  for (const name of CLAUDE_WINDOWS) {
    const w = rl[name];
    const used = Number(w?.utilization);
    if (w?.utilization == null || !Number.isFinite(used)) continue;
    windows.push({ name, usedPercent: Math.max(0, Math.min(100, Math.round(used))), resetsAt: toMs(w.resets_at ?? w.resetsAt), windowMins: name === "five_hour" ? 300 : 10080 });
  }
  if (!windows.length) return null;
  const credits = Number(resp.rate_limit_reset_credits?.available_count ?? resp.rateLimitResetCredits?.availableCount);
  // A full window refuses calls until its reset, unless paid extra usage is on. Not by the rounded number: 99.6 isn't full.
  const full = CLAUDE_WINDOWS.some((n) => Number(rl[n]?.utilization_precise ?? rl[n]?.utilization ?? 0) >= 100) && rl.extra_usage?.is_enabled !== true;
  return { provider: "anthropic", source: "claude get_usage", at: now, allowed: full ? false : null, windows, ...(credits > 0 ? { resetCredits: credits } : {}) };
}

/**
 * Asks Claude Code for its usage. Returns { ok: true, snapshot } or { ok: false, reason }. Never throws.
 * `start` is startProcess (tests pass their own); the whole thing is bounded by `timeoutMs`.
 */
export async function readClaudeUsage({ bin, env = process.env, timeoutMs = 15000, now = Date.now, start = startProcess } = {}) {
  if (!bin) return { ok: false, reason: "Claude Code isn't installed" };
  let p;
  try { p = start({ bin, args: CLAUDE_ARGS, env: { ...env, ...QUIET } }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 200) }; }
  const { child } = p;
  return await new Promise((resolve) => {
    let buf = "", done = false, sent = 0;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* closed */ }
      // It ends by itself once its input is closed; one that doesn't is stopped.
      const stopper = setTimeout(() => p.stop().catch(() => {}), 3000);
      p.exited.then(() => clearTimeout(stopper), () => clearTimeout(stopper));
      resolve(r);
    };
    const send = (subtype, extra = {}) => {
      sent += 1;
      try { child.stdin.write(JSON.stringify({ type: "control_request", request_id: `baton-${sent}`, request: { subtype, ...extra } }) + "\n"); } catch { /* it has gone: the exit says so */ }
    };
    const timer = setTimeout(() => finish({ ok: false, reason: `Claude Code didn't answer within ${Math.round(timeoutMs / 1000)} s` }), timeoutMs);
    child.stdin.on("error", () => {});
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.includes("control_response")) continue;
        let r; try { r = JSON.parse(line); } catch { continue; }
        const res = r.response ?? {};
        if (r.type !== "control_response") continue;
        if (res.subtype === "error") { finish({ ok: false, reason: `Claude Code said: ${String(res.error ?? "error").slice(0, 160)}` }); return; }
        if (res.request_id === "baton-1") { send("get_usage", { skip_behaviors: true }); continue; }
        if (res.request_id === "baton-2") {
          const snap = claudeUsageSnapshot(res.response ?? {}, { now: now() });
          // Signed out, or signed in without a subscription, Claude Code 2.1.358 says rate_limits_available: false.
          finish(snap ? { ok: true, snapshot: snap } : { ok: false, reason: res.response?.rate_limits_available === false ? "Claude Code has no usage limits to report here (signed out, or not signed in with a Claude subscription)" : "Claude Code answered without a usage reading" });
          return;
        }
      }
    });
    child.stderr?.on("data", () => {});
    child.on("error", (e) => finish({ ok: false, reason: `Claude Code could not start (${e.code ?? e.message})` }));
    p.exited.then((code) => finish({ ok: false, reason: `Claude Code ended (code ${code}) without a usage reading` }));
    send("initialize");
  });
}

const windowName = (w) => {
  const s = String(w ?? "").toLowerCase();
  const mins = /^\d+$/.test(s) ? Number(s) : /^(\d+)\s*h/.test(s) ? Number(s.match(/^(\d+)/)[1]) * 60 : /^(\d+)\s*d/.test(s) ? Number(s.match(/^(\d+)/)[1]) * 1440 : /week/.test(s) ? 10080 : /day/.test(s) ? 1440 : null;
  return { name: mins === 10080 ? "weekly" : mins && mins % 60 === 0 && mins < 1440 ? `${mins / 60}-hour` : mins === 1440 ? "daily" : s || "usage", windowMins: mins };
};
const groupName = (g) => String(g?.name ?? g?.display_name ?? g?.displayName ?? g?.label ?? g?.id ?? "").trim();
const groupModels = (g) => [g?.models, g?.model_ids, g?.modelIds].flat().filter(Boolean).map((m) => String(typeof m === "object" ? m.id ?? m.name ?? "" : m).toLowerCase()).filter(Boolean);

/** `agy usage --json` → a snapshot with each group's windows (`group` on each), or null. */
export function agyUsageSnapshot(json, { now = Date.now() } = {}) {
  const groups = json?.command?.data?.groups ?? json?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const windows = [];
  for (const g of groups) {
    const group = groupName(g) || "default", models = groupModels(g);
    for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
      const left = Number(b?.remaining_fraction ?? b?.remainingFraction);
      if (b?.remaining_fraction == null && b?.remainingFraction == null) continue;
      if (!Number.isFinite(left)) continue;
      const { name, windowMins } = windowName(b.window);
      windows.push({ name, usedPercent: Math.max(0, Math.min(100, Math.round((1 - left) * 100))), resetsAt: toMs(b.reset_time ?? b.resetTime), windowMins, group, ...(models.length ? { models } : {}) });
    }
  }
  return windows.length ? { provider: "agy", source: "agy usage --json", at: now, allowed: null, windows } : null;
}

/** Whether a group (by its listed models, else its name) is the one of `model`. */
function groupHas(w, model, all) {
  const m = String(model ?? "").toLowerCase();
  if (!m) return false;
  if (w.models?.length) return w.models.some((x) => x === m || m.includes(x) || x.includes(m));
  // Real names: "Gemini Models", and one group for two makers ("Claude and GPT Models").
  const words = String(w.group ?? "").toLowerCase().split(/[^a-z0-9.]+/).filter((x) => x && !/^(models?|and|other|group|limits?|usage)$/.test(x));
  return words.length > 0 && (all ? words.every((x) => m.includes(x)) : words.some((x) => m.includes(x)));
}

/**
 * The windows that limit `model`. A snapshot without groups is one limit for every model; with groups,
 * only the model's own group counts, and a model in no known group has no known reading.
 */
export function windowsFor(snapshot, model) {
  const all = snapshot?.windows ?? [];
  if (!all.some((w) => w.group)) return all;
  // No model set: agy's own default, whose group is known only when there is just one.
  if (!model) return new Set(all.map((w) => w.group)).size === 1 ? all : [];
  // A group all of whose words fit ("Gemini 3 Pro") before one that fits in part.
  const own = all.filter((w) => w.group && groupHas(w, model, true));
  return own.length ? own : all.filter((w) => w.group && groupHas(w, model, false));
}
