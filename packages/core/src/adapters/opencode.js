// OpenCode (D-181), run for real on 1.18.18 (D-228). `opencode run --format json` reads the prompt from piped stdin when no
// message argument is given, and prints one JSON event per line:
//   { type, timestamp, sessionID, part | error }
// where type is text | reasoning | tool_use | step_start | step_finish | error. Text events carry
// only the new text of a part, so a message's text is the concatenation of its events.
// step_finish carries { reason, cost, tokens: { input, output, reasoning, cache: { read, write } } }.
// An error is { name, data: { message, statusCode } }.
// Permissions: without --auto it edits and runs commands inside the project and refuses the rest by itself.
import { defineAdapter, envOf } from "../adapter.js";
import { GatewayError, classifyText } from "../errors.js";
import { findCli, npmShimTarget } from "../process.js";
import { schemaInstructions, lastLines } from "../prompt.js";
import { estimateTokens } from "../tokens.js";
import { probeCli, helpHas } from "../probe.js";
import { openCodeModelsUsed, OWN_TITLE } from "../opencode-db.js";
import { refusalLine } from "../opencode-log.js";

/** "provider/model", as `opencode models` lists them and `--model` takes them. */
export const OPENCODE_MODEL_ID = /^[\w.-]+\/\S+$/;

export const OPENCODE_EXPERIMENTAL = "experimental: real edits, takeovers and errors checked on 1.18.18, on small tasks";

/** What this opencode version supports, from `--version` and `run --help` (no model calls). */
export async function probeOpencode(bin, env) {
  const p = await probeCli(bin, { env, helpArgs: ["run", "--help"] });
  const json = helpHas(p.help, "--format") && /\bjson\b/.test(p.help);
  return {
    tool: "opencode", version: p.version, versionText: p.versionText, experimental: OPENCODE_EXPERIMENTAL,
    drivers: [{ id: "json", available: json, reason: json ? "headless `run --format json`" : "this version has no `run --format json`" }],
    selected: json ? "json" : null,
    auto: helpHas(p.help, "--auto"),
    archived: helpHas(p.help, "--archived"),
    agents: helpHas(p.help, "--agent"),
    title: helpHas(p.help, "--title"),
    logs: helpHas(p.help, "--print-logs") && helpHas(p.help, "--log-level"),
    features: { nativeResume: false, structuredOutput: false, streaming: json, quotaSignal: null, agentMode: true, acp: false }
  };
}

export function opencodeBin(env) {
  const found = findCli("opencode", { env, envVar: "OPENCODE_BIN" });
  if (found && /\.cmd$/i.test(found)) return npmShimTarget(found) ?? found;
  return found;
}

/** OpenCode's error as one line: its message, with the status code and the error's name when they add something. */
function errorText(e) {
  const d = e?.data ?? {};
  const said = d.message ?? e?.message ?? e?.name ?? e?.type ?? "unknown error";
  const extra = [d.statusCode, /auth/i.test(e?.name ?? "") ? "not signed in" : null].filter(Boolean);
  return extra.length ? `${said} (${extra.join(", ")})` : String(said);
}

/**
 * Ends a run that only waits (D-412): a company refused, and then `limitMs` of silence, or five times that when it
 * wasn't for a limit. OpenCode's own tries come at most 40 seconds apart; anything longer is how long it was told to
 * wait, hours at a limit. Returns readers for what it prints, and `end` for when it is over.
 */
export function waitWatch({ limitMs = 60000 } = {}) {
  let timer = null, rest = "";
  const end = () => { clearTimeout(timer); timer = null; };
  return {
    end,
    onStdout: end, // it goes on
    onStderr(chunk, stop) {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop();
      for (const said of lines.map(refusalLine).filter(Boolean)) {
        const { code } = classifyText(said.text), limit = code === "QUOTA_LIMIT" || code === "INSUFFICIENT_BALANCE";
        end();
        timer = setTimeout(() => stop(new GatewayError(`opencode: ${said.text} (it was told to wait)`, { code })), limit ? limitMs : 5 * limitMs);
      }
    }
  };
}

/** Reads the event lines of one `run --format json`: the answer, usage, cost, session id and any error. */
export function parseOpencodeEvents(stdout) {
  const texts = new Map();
  let lastText = null, sessionID = null, error = null, cost = 0, steps = 0;
  const usage = { input: 0, output: 0, cacheRead: 0 };
  for (const line of String(stdout ?? "").split("\n")) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    let e;
    try { e = JSON.parse(s); } catch { continue; }
    if (!e || typeof e.type !== "string") continue;
    sessionID ??= e.sessionID ?? e.part?.sessionID ?? null;
    if (e.type === "text" && typeof e.part?.text === "string") {
      const id = e.part.messageID ?? "";
      texts.set(id, (texts.get(id) ?? "") + e.part.text);
      lastText = id;
    } else if (e.type === "step_finish") {
      steps++;
      const t = e.part?.tokens ?? {};
      usage.input += Number(t.input ?? 0) + Number(t.cache?.write ?? 0);
      usage.cacheRead += Number(t.cache?.read ?? 0);
      usage.output += Number(t.output ?? 0) + Number(t.reasoning ?? 0);
      cost += Number(e.part?.cost ?? 0);
    } else if (e.type === "error") {
      error = errorText(e.error);
    }
  }
  // The answer is the last assistant message that wrote text; earlier ones were steps before tool calls.
  return { text: lastText == null ? "" : texts.get(lastText).trim(), usage, cost, steps, sessionID, error };
}

export default defineAdapter({
  id: "opencode",
  kind: "cli",
  capabilities() {
    return { contextWindow: 200000, maxOutput: 32000, structuredOutput: "prompt", nativeResume: false, streaming: false, agentMode: true, tokenFamily: "generic", cost: { billing: "metered" }, quotaScope: "target" };
  },
  async probe(ctx, target = {}) {
    const bin = target.bin ?? opencodeBin(ctx.env);
    if (!bin) return { tool: "opencode", installed: false, reason: "opencode not found on PATH (see opencode.ai, or set OPENCODE_BIN)" };
    return { installed: true, bin, ...(await probeOpencode(bin, ctx.env)) };
  },
  async detect(ctx) {
    const bin = opencodeBin(ctx.env);
    if (!bin) return [];
    // OpenCode runs whichever provider and model you set up in it; cli-baton can't tell how strong that is.
    // `opencode` is the model you last used there; each one picked with `cli-baton models` is its own (D-229).
    const one = (id, model, ...tags) => ({ id, model, tier: "balanced", adapter: "opencode", provider: "opencode", bin, tags: ["experimental", "any-provider", ...tags] });
    const last = envOf(ctx, "OPENCODE_MODEL") ?? (await openCodeModelsUsed(ctx.env))[0]?.model ?? null;
    return [one("opencode", last), ...Object.entries(ctx.pickedModels ?? {}).filter(([id]) => id !== "opencode").map(([id, model]) => one(id, model, "picked"))];
  },
  async invoke(req, ctx) {
    const bin = req.target.bin ?? opencodeBin(ctx.env);
    if (!bin) throw new GatewayError("opencode CLI not found", { code: "CLI_NOT_FOUND" });
    const probe = await probeOpencode(bin, ctx.env).catch(() => ({}));
    const args = ["run", "--format", "json"];
    if (req.target.model) args.push("--model", req.target.model);
    // Plain prompts run in cli-baton's empty work folder and stay out of your session list: archived
    // where OpenCode can do that, else deleted once answered (below).
    if (req.mode !== "agent" && probe.archived) args.push("--archived");
    // Its own read-only agent: it reads and answers, and makes no edits.
    if (req.mode === "agent" && !req.allowEdits && probe.agents) args.push("--agent", "plan");
    // Agent mode with full access approves what OpenCode would ask about, except what your config denies.
    if (req.mode === "agent" && req.allowEdits && req.fullAccess && probe.auto !== false) args.push("--auto");
    // Named, so its sessions aren't taken for ones where you chose the model.
    if (probe.title) args.push("--title", OWN_TITLE);
    for (const a of req.target.extraArgs ?? []) args.push(a);
    let prompt = req.prompt;
    if (req.schema) prompt += `\n\n${schemaInstructions(req.schema)}`;
    // Its log, errors only: the one place that says it is waiting for a limit.
    if (probe.logs) args.push("--print-logs", "--log-level", "ERROR");
    const watch = waitWatch({ limitMs: Number(ctx.env?.CLI_BATON_OPENCODE_WAIT_MS) || undefined });
    const r = await ctx.spawn({ bin, args, stdin: prompt, cwd: req.mode === "agent" ? req.cwd : ctx.workDir, onStdout: watch.onStdout, onStderr: watch.onStderr }).finally(watch.end);
    const j = parseOpencodeEvents(r.stdout);
    const side = (args) => ctx.spawn({ bin, args, stdin: "", cwd: ctx.workDir }).catch(() => null);
    // Only the session this very call made; one that can't be deleted is only clutter.
    if (req.mode !== "agent" && !probe.archived && /^ses_\w+$/.test(j.sessionID ?? "")) await side(["session", "delete", j.sessionID]);
    if (j.error) {
      // A model OpenCode doesn't have is reported only as "Unexpected server error": ask it what it has.
      if (req.target.model && /unexpected server error/i.test(j.error)) {
        const known = (await side(["models"]))?.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => OPENCODE_MODEL_ID.test(l)) ?? [];
        if (known.length && !known.includes(req.target.model)) throw new GatewayError(`opencode has no model "${req.target.model}" (\`opencode models\` lists them)`, { code: "MODEL_NOT_FOUND" });
      }
      throw new GatewayError(`opencode: ${j.error}`);
    }
    if (r.code !== 0) throw new GatewayError(`opencode exited with code ${r.code}: ${lastLines(`${r.stderr}\n${r.stdout}`)}`);
    if (!j.text) {
      if (!j.steps) throw new GatewayError(`opencode printed no JSON events: ${lastLines(r.stdout, 3, 300)}`, { code: "BAD_JSON" });
      const refused = /permission requested: [^\n]*/.exec(r.stderr ?? "")?.[0];
      throw new GatewayError(`opencode returned an empty response${refused ? ` (${refused})` : ""}`, { code: "EMPTY_OUTPUT" });
    }
    return {
      text: j.text,
      // Cache reads count 0.1x, as for the other agents.
      usage: { input: Math.round(j.usage.input + 0.1 * j.usage.cacheRead) || estimateTokens(prompt, "generic"), output: j.usage.output || estimateTokens(j.text, "generic") },
      model: req.target.model ?? null,
      nativeId: j.sessionID
    };
  }
});
