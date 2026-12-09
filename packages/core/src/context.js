// Context compiler: builds one request from ranked sources and fits it to a token budget.
// Pinned sources are never dropped; others are kept, degraded (truncated/summarized) or dropped
// in score order. Output is assembled in a canonical order so prompt prefixes stay stable
// (good for provider prompt caching), with a trace of every decision.
import { estimateTokens, countClasses, tokensFromCounts } from "./tokens.js";
import { GatewayError } from "./errors.js";

export const KIND_ORDER = ["system", "memory", "handoff", "note", "file", "tool-result", "history", "user"];
export const DEFAULT_PRIORITY = { system: 100, user: 100, memory: 90, handoff: 88, note: 80, file: 60, "tool-result": 50, history: 40 };
const DEFAULT_SHRINK = { memory: ["truncate-middle"], handoff: ["truncate-middle"], file: ["truncate-middle"], "tool-result": ["head"], history: ["summary", "truncate-middle"], note: [], system: [], user: [] };
const MIN_USEFUL_TOKENS = 48;

/**
 * @param {object} p
 * @param {Array<object>} p.sources  ContextSource[]
 * @param {number} p.budget          max input tokens for the compiled request
 * @param {string} [p.family]        token family of the target
 * @returns {Promise<{system:string, messages:Array<{role:string,content:string}>, tokens:number, budget:number, trace:object}>}
 */
export async function compileContext({ sources, budget, family = "generic" }) {
  if (!Number.isFinite(budget) || budget <= 0) throw new GatewayError(`context budget must be a positive number (got ${budget})`, { code: "INVALID_REQUEST" });
  const items = [];
  let seq = 0;
  for (const raw of sources ?? []) {
    if (!raw) continue;
    const kind = KIND_ORDER.includes(raw.kind) ? raw.kind : null;
    if (!kind) throw new GatewayError(`context source ${raw.id ?? "?"} has unknown kind "${raw.kind}"`, { code: "INVALID_REQUEST" });
    const text = typeof raw.text === "function" ? String(await raw.text()) : String(raw.text ?? "");
    if (!text.trim() && kind !== "user") continue;
    const counts = countClasses(text);
    items.push({
      id: raw.id ?? `${kind}-${seq}`,
      kind,
      role: raw.role ?? (kind === "history" ? "user" : undefined),
      text,
      title: raw.title,
      summary: raw.summary,
      variants: Array.isArray(raw.variants) ? raw.variants.filter((v) => typeof v === "string" && v.trim()) : [],
      pinned: raw.pinned ?? (kind === "system" || kind === "user"),
      priority: raw.priority ?? DEFAULT_PRIORITY[kind],
      recency: raw.recency ?? 0,
      shrink: raw.shrink ?? DEFAULT_SHRINK[kind],
      seq: seq++,
      tokens: tokensFromCounts(counts, family),
      counts
    });
  }

  // Wrapper overhead per section (headers, separators) is charged up front.
  const overhead = (it) => (it.kind === "history" || it.kind === "user" ? 4 : 8);
  const pinned = items.filter((i) => i.pinned);
  const pinnedTokens = pinned.reduce((a, i) => a + i.tokens + overhead(i), 0);
  if (pinnedTokens > budget) {
    throw new GatewayError(`pinned context needs ~${pinnedTokens} tokens but the budget is ${budget}`, {
      code: "CONTEXT_OVERFLOW",
      details: { budget, pinnedTokens, pinned: pinned.map((i) => ({ id: i.id, kind: i.kind, tokens: i.tokens })).sort((a, b) => b.tokens - a.tokens) }
    });
  }

  // Score: priority, boosted by recency within history so the newest turns win.
  const hist = items.filter((i) => i.kind === "history" && !i.pinned);
  const maxRec = Math.max(1, ...hist.map((i) => i.recency));
  for (const it of items) it.score = it.priority + (it.kind === "history" ? 15 * (it.recency / maxRec) : 0);

  const trace = [];
  let remaining = budget - pinnedTokens;
  for (const it of pinned) { it.action = "kept"; trace.push(entry(it, "kept", "pinned")); }
  const rest = items.filter((i) => !i.pinned).sort((a, b) => b.score - a.score || b.recency - a.recency || a.seq - b.seq);
  for (const it of rest) {
    const cost = it.tokens + overhead(it);
    if (cost <= remaining) { it.action = "kept"; remaining -= cost; trace.push(entry(it, "kept", "fits")); continue; }
    const room = remaining - overhead(it);
    let done = false;
    // Author-provided smaller renderings, largest first: they lose the least.
    for (const v of it.variants) {
      const t = estimateTokens(v, family);
      if (t <= room) {
        const from = it.tokens;
        it.text = v; it.tokens = t; it.action = "compacted"; remaining -= t + overhead(it);
        trace.push(entry(it, "compacted", `used a compact variant (~${t}) instead of ~${from}`, from)); done = true; break;
      }
    }
    for (const how of done ? [] : it.shrink ?? []) {
      if (how === "summary") {
        if (!it.summary) continue;
        const t = estimateTokens(it.summary, family);
        if (t <= room) {
          const from = it.tokens;
          it.text = it.summary; it.tokens = t; it.action = "summarized"; remaining -= t + overhead(it);
          trace.push(entry(it, "summarized", `full text (~${from}) did not fit in ${room}`, from)); done = true; break;
        }
        continue;
      }
      if (room < MIN_USEFUL_TOKENS) break;
      const cut = shrinkTo(it, room, how, family);
      if (cut) {
        const from = it.tokens;
        it.text = cut.text; it.tokens = cut.tokens; it.action = "truncated"; remaining -= cut.tokens + overhead(it);
        trace.push(entry(it, "truncated", `${how}: ~${from} tokens cut to fit ${room}`, from)); done = true; break;
      }
    }
    if (!done) { it.action = "dropped"; trace.push(entry(it, "dropped", room < MIN_USEFUL_TOKENS ? "budget exhausted" : `needs ~${it.tokens}, ${Math.max(0, room)} left and no allowed degradation fits`)); }
  }

  // Assemble in canonical order.
  const kept = items.filter((i) => i.action !== "dropped");
  const byKind = (k) => kept.filter((i) => i.kind === k).sort((a, b) => a.seq - b.seq);
  const sections = [];
  for (const it of byKind("system")) sections.push(it.text);
  for (const it of byKind("memory")) sections.push(`## Project memory\n${it.text}`);
  for (const it of byKind("handoff")) sections.push(it.text);
  const notes = byKind("note");
  if (notes.length) sections.push(`## Notes\n${notes.map((n) => `- ${n.text}`).join("\n")}`);
  for (const it of byKind("file")) sections.push(`## File: ${it.title ?? it.id}\n${it.text}`);
  for (const it of byKind("tool-result")) sections.push(`## Tool result: ${it.title ?? it.id}\n${it.text}`);
  const messages = [];
  const history = byKind("history").sort((a, b) => a.recency - b.recency || a.seq - b.seq);
  const droppedHistory = items.filter((i) => i.kind === "history" && i.action === "dropped").length;
  if (droppedHistory) sections.push(`(${droppedHistory} earlier turn${droppedHistory === 1 ? "" : "s"} omitted to fit the context window.)`);
  for (const it of history) messages.push({ role: it.role === "assistant" ? "assistant" : "user", content: it.text });
  for (const it of byKind("user")) messages.push({ role: "user", content: it.text });

  const used = budget - remaining;
  const summary = { budget, used, pinnedTokens, kept: 0, compacted: 0, truncated: 0, summarized: 0, dropped: 0 };
  for (const t of trace) summary[t.action] += 1;
  trace.sort((a, b) => a.order - b.order);
  return { system: sections.join("\n\n"), messages, tokens: used, budget, trace: { ...summary, family, sources: trace.map(({ order, ...t }) => t) } };
}

function entry(it, action, reason, fromTokens) {
  const e = { id: it.id, kind: it.kind, action, reason, tokens: it.tokens, score: Math.round(it.score * 10) / 10, order: it.seq };
  if (fromTokens != null) e.fromTokens = fromTokens;
  return e;
}

// Cut text to fit `room` tokens. Uses the source's tokens/char ratio for a first guess and
// re-estimates; at most a few passes.
function shrinkTo(it, room, how, family) {
  const marker = "\n[… truncated …]\n";
  const ratio = it.tokens / Math.max(1, it.text.length);
  let chars = Math.floor((room / Math.max(ratio, 1e-6)) * 0.97) - marker.length;
  for (let pass = 0; pass < 6 && chars > 0; pass++) {
    let text;
    if (how === "head") text = it.text.slice(0, chars) + marker;
    else if (how === "tail") text = marker + it.text.slice(it.text.length - chars);
    else { const h = Math.ceil(chars * 0.6); text = it.text.slice(0, h) + marker + it.text.slice(it.text.length - (chars - h)); }
    const tokens = estimateTokens(text, family);
    if (tokens <= room) return { text, tokens };
    chars = Math.floor(chars * Math.min(0.95, room / tokens));
  }
  return null;
}
