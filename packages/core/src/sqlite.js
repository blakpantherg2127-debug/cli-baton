// Node's own SQLite, for the agents that keep their sessions in a database: no dependency. null in a Node without it.
let lib = null;
export function sqlite() {
  if (lib) return lib;
  // node:sqlite says it is experimental when it is first used; that note is for its developers, not users.
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => (/SQLite/i.test(String(w?.message ?? w)) ? undefined : emit.call(process, w, ...rest));
  try { return (lib = process.getBuiltinModule?.("node:sqlite") ?? null); } catch { return null; } finally { process.emitWarning = emit; }
}
