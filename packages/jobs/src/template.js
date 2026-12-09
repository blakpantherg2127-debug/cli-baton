// {{item.field}}, {{item}}, {{vars.name}} / {{name}} (saved step outputs), {{seq}}, {{done}}.
export function render(template, ctx) {
  return String(template).replace(/\{\{\s*([\w.[\]-]+)\s*\}\}/g, (_, path) => {
    const v = lookup(ctx, path);
    if (v === undefined || v === null) return "";
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

function lookup(ctx, path) {
  const parts = path.split(".");
  let cur = parts[0] in ctx ? ctx : ctx.vars ?? {};
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

// Deep render of strings inside objects/arrays (messages, x_validate...).
export function renderDeep(value, ctx) {
  if (typeof value === "string") {
    // "{{item.n}}" alone keeps a number/boolean type (e.g. x_validate lengths).
    const whole = value.match(/^\{\{\s*([\w.[\]-]+)\s*\}\}$/);
    if (whole) {
      const raw = lookup(ctx, whole[1]);
      if (typeof raw === "number" || typeof raw === "boolean") return raw;
    }
    return render(value, ctx);
  }
  if (Array.isArray(value)) return value.map((v) => renderDeep(v, ctx));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renderDeep(v, ctx)]));
  return value;
}
