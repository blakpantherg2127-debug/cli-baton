// node:sqlite prints an ExperimentalWarning once; hide only that one. Import before node:sqlite.
const origEmit = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  const text = typeof warning === "string" ? warning : warning?.message;
  if (/SQLite is an experimental feature/.test(text ?? "")) return;
  return origEmit.call(process, warning, ...rest);
};
