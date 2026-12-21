// The user's own order of agents and models (D-181): `cli-baton models --order codex,claude-opus`
// and `--skip agy-fast`. Machine-wide, in cli-baton's shared state folder. It comes before
// everything cli-baton would choose by itself: the default order, the CLI's own model setting and
// what the track record learned. An explicit --on list still overrides it for one relay.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const FILE = "model-order.json";
const fileOf = (gw) => (gw?.sharedDir ? join(gw.sharedDir, FILE) : null);

/** { order: [ids], skip: [ids] } as saved, or null when the user set none. */
export function readModelOrder(gw) {
  const f = fileOf(gw);
  if (!f || !existsSync(f)) return null;
  try {
    const j = JSON.parse(readFileSync(f, "utf8"));
    const list = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === "string" && s) : []);
    const o = { order: list(j.order), skip: list(j.skip) };
    return o.order.length || o.skip.length ? o : null;
  } catch { return null; }
}

/** Saves the order (null or empty lists remove it). */
export function writeModelOrder(gw, { order = [], skip = [] } = {}) {
  const f = fileOf(gw);
  if (!f) throw new Error("no shared state folder to keep the order in");
  if (!order.length && !skip.length) { rmSync(f, { force: true }); return null; }
  mkdirSync(gw.sharedDir, { recursive: true });
  writeFileSync(f, JSON.stringify({ order, skip }, null, 2) + "\n");
  return { order, skip };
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
