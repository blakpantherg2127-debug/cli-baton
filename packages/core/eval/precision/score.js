// Handoff precision (D-162): of what a handoff lists under Decisions and Facts, how much is a real
// decision or fact, on long sessions labelled sentence by sentence (sessions.js). Offline, no model
// calls: each session is written in its vendor's log shape, imported the way `cli-baton continue`
// imports it, and the skeleton is built from the result.
import { SESSIONS, claudeLog, codexLog } from "./sessions.js";
import { fromClaudeCode, fromCodexRollout } from "../../src/spec.js";
import { Session } from "../../src/sessions.js";
import { buildSkeleton } from "../../src/handoff.js";

// Labels are matched to items by their words, independent of how the extractor splits sentences.
const norm = (s) => String(s).replace(/\*\*/g, "").replace(/^\s*(?:[-*•]|\d+[.)]|>)\s+/, "").replace(/\s+/g, " ").trim().toLowerCase();

/** Every labelled piece of text in a session: its turns' sentences and its compaction summary's lines. */
export function labelsOf(s) {
  const out = [];
  for (const [, parts] of s.turns) for (const [label, text] of parts) out.push({ label, text: norm(text) });
  for (const [label, text] of s.summary ?? []) out.push({ label, text: norm(text) });
  return out.filter((l) => l.text.length > 2);
}

/** The label an extracted item came from: the labelled text it is a piece of, or failing that the longest labelled text inside it. */
export function labelFor(item, labels) {
  const core = norm(item).replace(/…$/, "").trim();
  const within = labels.filter((l) => l.text.includes(core)).sort((a, b) => a.text.length - b.text.length)[0];
  if (within) return within;
  return labels.filter((l) => core.includes(l.text)).sort((a, b) => b.text.length - a.text.length)[0] ?? null;
}

/** An item cut short in the middle of a word ("…the cutover only wai…"): its source goes on with a letter or digit right where it stops. */
export function cutMidWord(item, label) {
  if (!String(item).endsWith("…") || !label) return false;
  const core = norm(item).replace(/…$/, "");
  const at = label.text.indexOf(core);
  if (at < 0) return false;
  const before = core.slice(-1), after = label.text[at + core.length] ?? "";
  return /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after);
}

export function skeletonOf(s) {
  const records = s.tool === "claude" ? fromClaudeCode(claudeLog(s)) : fromCodexRollout(codexLog(s));
  const session = new Session(s.id);
  for (const r of records) if (r.type === "turn") session.apply(r);
  return buildSkeleton(session);
}

/** Precision and recall of Decisions and Facts over every fixture session. */
export function scorePrecision(sessions = SESSIONS) {
  const rows = [];
  let extracted = 0, real = 0, noise = 0, unlabelled = 0, cut = 0, wanted = 0, found = 0;
  for (const s of sessions) {
    const labels = labelsOf(s);
    const sk = skeletonOf(s);
    const items = [...(sk.decisions ?? []), ...(sk.facts ?? [])];
    const hit = new Set();
    const row = { id: s.id, extracted: items.length, real: 0, noise: 0, unlabelled: [], noiseItems: [], cut: 0 };
    for (const it of items) {
      const l = labelFor(it, labels);
      if (cutMidWord(it, l)) row.cut++;
      if (!l) row.unlabelled.push(it);
      else if (l.label === "R") { row.real++; hit.add(l.text); }
      else { row.noise++; row.noiseItems.push(it); }
    }
    // The goal is shown on its own line, so a real sentence that is the goal counts as kept.
    if (sk.goal) for (const l of labels) if (l.label === "R" && labelFor(sk.goal, [l])) hit.add(l.text);
    const rs = new Set(labels.filter((l) => l.label === "R").map((l) => l.text));
    row.wanted = rs.size; row.found = [...hit].filter((t) => rs.has(t)).length;
    row.precision = row.extracted ? row.real / row.extracted : 1;
    row.recall = row.wanted ? row.found / row.wanted : 1;
    rows.push(row);
    extracted += row.extracted; real += row.real; noise += row.noise; unlabelled += row.unlabelled.length; cut += row.cut; wanted += row.wanted; found += row.found;
  }
  return { sessions: rows, extracted, real, noise, unlabelled, cut, precision: extracted ? real / extracted : 1, recall: wanted ? found / wanted : 1, wanted, found };
}

export function precisionLine(r) {
  return `handoff precision: ${r.real}/${r.extracted} decisions and facts are real (${(r.precision * 100).toFixed(1)}%), ${r.found}/${r.wanted} real ones kept (recall ${(r.recall * 100).toFixed(1)}%), ${r.cut} cut mid-word, ${r.unlabelled} unlabelled, over ${r.sessions.length} sessions`;
}
