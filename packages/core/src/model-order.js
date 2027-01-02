// The user's own order of agents and models (D-182): `cli-baton models --order codex,claude-opus`
// and `--skip agy-fast`. Machine-wide, in cli-baton's shared state folder. It comes before
// everything cli-baton would choose by itself: the default order, the CLI's own model setting and
// what the track record learned. An explicit --on list still overrides it for one relay.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, renameSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const FILE = "model-order.json";
const fileOf = (gw) => (gw?.sharedDir ? join(gw.sharedDir, FILE) : null);

/**
 * { order: [ids], skip: [ids], opencode: { id: "provider/model" } } as saved, or null when the user
 * set none. `opencode` holds the OpenCode models in the order: each is an agent of its own (D-229).
 */
export function readModelOrder(gw) {
  const f = fileOf(gw);
  if (!f || !existsSync(f)) return null;
  try {
    const j = JSON.parse(readFileSync(f, "utf8"));
    const list = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === "string" && s) : []);
    const models = Object.entries(j.opencode ?? {}).filter(([id, m]) => /^[A-Za-z0-9._-]+$/.test(id) && typeof m === "string" && m);
    const o = { order: list(j.order), skip: list(j.skip), opencode: Object.fromEntries(models) };
    return o.order.length || o.skip.length ? o : null;
  } catch { return null; }
}

/** Saves the order (null or empty lists remove it). */
export function writeModelOrder(gw, { order = [], skip = [], opencode = {} } = {}) {
  const f = fileOf(gw);
  if (!f) throw new Error("no shared state folder to keep the order in");
  if (!order.length && !skip.length) { rmSync(f, { force: true }); return null; }
  mkdirSync(gw.sharedDir, { recursive: true });
  const models = Object.fromEntries(Object.entries(opencode).filter(([id]) => order.includes(id)));
  const saved = { order, skip, ...(Object.keys(models).length ? { opencode: models } : {}) };
  // Written beside it, then put in its place: a failed write never leaves a half or empty file.
  const tmp = `${f}.${process.pid}.tmp`;
  try { writeFileSync(tmp, JSON.stringify(saved, null, 2) + "\n"); renameSync(tmp, f); }
  catch (e) { rmSync(tmp, { force: true }); throw e; }
  return saved;
}

/** Whether the user set an order (then the track record doesn't reorder agents). */
export const hasModelOrder = (gw) => Boolean(readModelOrder(gw)?.order.length);

/** `ids` in the user's order: skipped ones out, listed ones first in their order, the rest after as they were. */
export function applyModelOrder(gw, ids, saved = readModelOrder(gw)) {
  if (!saved) return ids;
  const kept = ids.filter((id) => !saved.skip.includes(id));
  const listed = saved.order.filter((id) => kept.includes(id));
  return [...listed, ...kept.filter((id) => !listed.includes(id))];
}

/** What the saved order is now, to tell whether it changed meanwhile: "" without one. */
export function modelOrderStamp(gw) {
  const f = fileOf(gw);
  try { return f && existsSync(f) ? createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 16) : ""; } catch { return ""; }
}
