// Draft-07 validation (Ajv), validate rules, JSON extraction and schema helpers.
import Ajv from "ajv";
import addFormats from "ajv-formats";
const validators = new Map();
export function compileSchema(schema) {
  const key = JSON.stringify(schema);
  if (key.length > 65536) throw new Error("schema exceeds 64 KiB");
  if (validators.has(key)) return validators.get(key);
  const ajv = new Ajv({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: true, ownProperties: true, addUsedSchema: false });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  if (validate.$async) throw new Error("async schemas are unsupported");
  if (validators.size >= 128) validators.delete(validators.keys().next().value);
  validators.set(key, validate);
  return validate;
}
export function validateSchema(value, schema, path = "$") {
  const validate = compileSchema(schema ?? {});
  if (validate(value)) return [];
  return validate.errors.slice(0, 20).map(e => `${path}${e.instancePath}: ${e.keyword === "required" ? `missing ${e.params.missingProperty}` : e.keyword === "additionalProperties" ? `unexpected property ${e.params.additionalProperty}` : e.keyword === "pattern" ? `does not match ${e.params.pattern}` : e.message}`);
}

// Resolve "lines[*].pron" / "a.b[0]" to a list of { path, value }.
export function resolvePath(root, path) {
  const tokens = [];
  for (const part of String(path ?? "").split(".").filter(Boolean)) {
    const m = part.match(/^([^[\]]*)((?:\[(?:\*|\d+)\])*)$/);
    if (!m) { tokens.push(part); continue; }
    if (m[1]) tokens.push(m[1]);
    for (const idx of m[2].matchAll(/\[(\*|\d+)\]/g)) tokens.push(idx[1] === "*" ? "*" : Number(idx[1]));
  }
  let current = [{ path: "$", value: root }];
  for (const t of tokens) {
    const next = [];
    for (const { path: p, value } of current) {
      if (t === "*") {
        if (Array.isArray(value)) value.forEach((item, i) => next.push({ path: `${p}[${i}]`, value: item }));
      } else if (typeof t === "number") {
        next.push({ path: `${p}[${t}]`, value: Array.isArray(value) ? value[t] : undefined });
      } else {
        next.push({ path: `${p}.${t}`, value: value && typeof value === "object" ? value[t] : undefined });
      }
    }
    current = next;
  }
  return current;
}

// x_validate: { schema?: bool, rules: [{ path, length|minLength|maxLength|pattern|nonEmpty|equals|oneOf }] }
export function applyRules(value, xValidate) {
  const errors = [];
  for (const rule of xValidate?.rules ?? []) {
    const hits = resolvePath(value, rule.path ?? "");
    if (hits.length === 0) { errors.push(`${rule.path}: not found`); continue; }
    for (const { path, value: v } of hits) {
      const len = Array.isArray(v) || typeof v === "string" ? v.length : undefined;
      if (rule.length != null && len !== rule.length) errors.push(`${path}: length ${len ?? "n/a"}, expected exactly ${rule.length}`);
      if (rule.minLength != null && !(len >= rule.minLength)) errors.push(`${path}: length ${len ?? "n/a"} < ${rule.minLength}`);
      if (rule.maxLength != null && !(len <= rule.maxLength)) errors.push(`${path}: length ${len ?? "n/a"} > ${rule.maxLength}`);
      if (rule.pattern && !(typeof v === "string" && new RegExp(rule.pattern, rule.flags ?? "u").test(v))) errors.push(`${path}: does not match ${rule.pattern}`);
      if (rule.nonEmpty && (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0))) errors.push(`${path}: empty`);
      if ("equals" in rule && JSON.stringify(v) !== JSON.stringify(rule.equals)) errors.push(`${path}: not equal to ${JSON.stringify(rule.equals)}`);
      if (rule.oneOf && !rule.oneOf.includes(v)) errors.push(`${path}: not one of ${JSON.stringify(rule.oneOf)}`);
    }
  }
  return errors;
}

// Sentences added to every backend's prompt so models know the hard constraints.
export function ruleHints(xValidate) {
  const hints = [];
  for (const rule of xValidate?.rules ?? []) {
    if (rule.length != null && !String(rule.path).includes("*")) hints.push(`Return exactly ${rule.length} items in \`${rule.path}\`.`);
  }
  return hints;
}

export function exampleFor(schema, { lengths = {}, path = "", seed = "x" } = {}) {
  if (!schema || typeof schema !== "object") return null;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf || schema.oneOf) return exampleFor((schema.anyOf ?? schema.oneOf)[0], { lengths, path, seed });
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type ?? (schema.properties ? "object" : "string");
  switch (type) {
    case "object": {
      const out = {};
      for (const [k, sub] of Object.entries(schema.properties ?? {})) out[k] = exampleFor(sub, { lengths, path: path ? `${path}.${k}` : k, seed });
      return out;
    }
    case "array": {
      const n = lengths[path] ?? Math.max(schema.minItems ?? 1, 1);
      return Array.from({ length: n }, (_, i) => exampleFor(schema.items ?? { type: "string" }, { lengths, path: `${path}[*]`, seed: `${seed}${i}` }));
    }
    case "integer": return schema.minimum ?? 1;
    case "number": return schema.minimum ?? 1;
    case "boolean": return true;
    case "null": return null;
    default: {
      if (schema.pattern === "^[A-Za-z' -]+$") return "ex-AM-ple";
      return schema.minLength > 1 ? "example".padEnd(schema.minLength, "x") : "example";
    }
  }
}

/**
 * The JSON in a model's answer. With `fits`, an answer that holds several values (an explanation with
 * code blocks, then the JSON, sometimes twice: found for real with Antigravity, D-227) gives the last
 * one that fits; when none fits, or without it, the first value as before.
 */
export function parseJsonPayload(text, fits = null) {
  if (fits) {
    let first;
    try { first = parseFirst(text); if (fits(first)) return first; } catch { /* look at every value */ }
    const good = jsonValues(String(text ?? "")).filter(fits);
    if (good.length) return good.at(-1);
    if (first !== undefined) return first;
  }
  return parseFirst(text);
}

/** Every object or array in a text that parses on its own, outermost only, in order. */
function jsonValues(text) {
  const out = [];
  for (let at = 0, tries = 0; tries < 500; tries++) {
    const next = text.slice(at).search(/[{[]/);
    if (next < 0) break;
    at += next;
    const s = extractFirstJson(text.slice(at));
    let ok = false;
    if (s) try { out.push(JSON.parse(s)); ok = true; } catch { /* code or prose, not JSON */ }
    at += ok ? s.length : 1;
  }
  return out;
}

function parseFirst(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) throw new Error("empty output");
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) return JSON.parse(fenced[1]);
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    const embedded = extractFirstJson(trimmed);
    if (embedded) return JSON.parse(embedded);
    throw error;
  }
}

function extractFirstJson(text) {
  const start = text.search(/[{[]/);
  if (start < 0) return null;
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

export function toGeminiSchema(schema) {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "additionalProperties" || k === "$schema" || k === "title" || k === "pattern") continue;
    if (k === "type" && typeof v === "string") out.type = v.toUpperCase();
    else if (k === "properties") out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    else out[k] = toGeminiSchema(v);
  }
  return out;
}

// OpenAI strict structured output (codex --output-schema) requires every object to set
// additionalProperties:false and to list all properties as required. Convert any schema to that
// form: originally optional properties become nullable, and stripStrictNulls() removes the nulls
// afterwards so the answer still validates against the caller's original schema.
export function toStrictSchema(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema;
  const out = { ...schema };
  for (const k of ["items", "not", "additionalItems", "contains"]) if (out[k] && typeof out[k] === "object") out[k] = Array.isArray(out[k]) ? out[k].map(toStrictSchema) : toStrictSchema(out[k]);
  for (const k of ["anyOf", "oneOf", "allOf"]) if (Array.isArray(out[k])) out[k] = out[k].map(toStrictSchema);
  for (const k of ["definitions", "$defs"]) if (out[k]) out[k] = Object.fromEntries(Object.entries(out[k]).map(([n, s]) => [n, toStrictSchema(s)]));
  const isObject = out.type === "object" || (Array.isArray(out.type) && out.type.includes("object")) || (out.properties && !out.type);
  if (isObject) {
    const props = out.properties ?? {};
    const required = new Set(out.required ?? []);
    out.properties = Object.fromEntries(Object.entries(props).map(([k, s]) => {
      const strict = toStrictSchema(s);
      return [k, required.has(k) ? strict : { anyOf: [strict, { type: "null" }] }];
    }));
    out.required = Object.keys(props);
    out.additionalProperties = false;
    if (!out.type) out.type = "object";
  }
  return out;
}

export function isStrictSchema(schema) {
  return JSON.stringify(toStrictSchema(schema)) === JSON.stringify(schema);
}

// Removes null values for properties the original schema did not require.
export function stripStrictNulls(value, schema) {
  if (!schema || typeof schema !== "object" || value == null) return value;
  if (Array.isArray(value)) return schema.items && !Array.isArray(schema.items) ? value.map((v) => stripStrictNulls(v, schema.items)) : value;
  if (typeof value !== "object" || !schema.properties) return value;
  const required = new Set(schema.required ?? []);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === null && !required.has(k) && schema.properties[k]) continue;
    out[k] = schema.properties[k] ? stripStrictNulls(v, schema.properties[k]) : v;
  }
  return out;
}
