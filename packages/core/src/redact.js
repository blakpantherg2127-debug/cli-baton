// Secret redaction for everything the gateway writes or emits: logs, events, ledger rows,
// session files, handoffs and error messages.

const SECRET_NAME_RE = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/i;

const PATTERNS = [
  // A private key is many lines that each look like nothing alone: the whole block goes, and a block cut off before
  // its end goes to the end of the text.
  [/-----BEGIN ([A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?)-----[\s\S]*?(?:-----END \1-----|$(?![\s\S]))/g, "-----BEGIN $1-----\n<redacted>\n-----END $1-----"],
  [/AIza[0-9A-Za-z_-]{20,}/g, "<redacted>"],                                   // Google API keys
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, "<redacted>"],                    // OpenAI / Anthropic / DeepSeek style
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g, "<redacted>"],    // GitHub tokens
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "<redacted>"],                            // Slack tokens
  [/\bAKIA[0-9A-Z]{16}\b/g, "<redacted>"],                                       // AWS access key ids
  [/https?:\/\/accounts\.google\.com\/[^\s"'<>]*/gi, "https://accounts.google.com/<redacted>"], // personal sign-in links
  [/([?&#](?:code|state|plt|token|id_token|access_token|refresh_token|oauth_token|sig|signature)=)[^&\s"'<>]+/gi, "$1<redacted>"],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/gi, "$1 <redacted>"],
  [/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"']+/gi, "$1<redacted>"],
  [/((?:"|')?(?:api[_-]?key|x-api-key|authorization|password|secret|token)(?:"|')?\s*[:=]\s*(?:"|')?)(?!<redacted>)[^\s"',}]{8,}/gi, "$1<redacted>"]
];

export function secretValuesFrom(env = {}, extra = []) {
  const out = [];
  for (const [k, v] of Object.entries(env)) {
    if (!v || !SECRET_NAME_RE.test(k)) continue;
    for (const part of [v, ...String(v).split(/[,\s;]+/)]) if (part && part.length >= 8) out.push(part);
  }
  for (const s of extra) if (s && String(s).length >= 8) out.push(String(s));
  return [...new Set(out)].sort((a, b) => b.length - a.length);
}

// Returns a redact(text) function bound to a set of known secret values.
export function createRedactor({ env = {}, secrets = [] } = {}) {
  const values = secretValuesFrom(env, secrets);
  return function redact(text) {
    let s = String(text ?? "");
    for (const v of values) if (s.includes(v)) s = s.split(v).join("<redacted>");
    for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
    return s;
  };
}

// Deep-redacts strings inside plain objects/arrays (for events and JSONL records).
export function redactDeep(value, redact) {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, redact));
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_NAME_RE.test(k) && typeof v === "string" && v.length >= 8 && !/^\d+$/.test(v) ? "<redacted>" : redactDeep(v, redact);
    return out;
  }
  return value;
}
