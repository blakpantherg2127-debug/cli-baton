// Credentials the work writes into the code: a token in a well-known format, or the value of one of
// the secrets in the relay's own environment (an agent can read them, and copy one into a config).
// Committed, a credential is in the branch's history for anyone who can read the repository, so a
// done that adds one is refused (D-101). Private keys are named for review instead: tests often
// need a throwaway one.

import { addedLines } from "./suppressions.js";
import { secretValuesFrom } from "./redact.js";

const TOKENS = [
  ["an AWS access key", /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{60,}/],
  ["a Slack token", /\bxox[abprs]-[0-9]{6,}-[A-Za-z0-9-]{10,}/],
  ["an Anthropic or OpenAI API key", /\bsk-(ant-[a-z0-9]+-|proj-)[A-Za-z0-9_-]{30,}|\bsk-[A-Za-z0-9]{40,}\b/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["a Stripe live key", /\b(sk|rk)_live_[0-9A-Za-z]{20,}/],
  ["a GitLab token", /\bglpat-[0-9A-Za-z_-]{20,}/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{36}\b/]
];
const PRIVATE_KEY = /-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY( BLOCK)?-----/;
const PLACEHOLDER = /example|x{6,}|your[_-]?|placeholder|dummy|fake|redacted|<|\$\{/i;
const SKIP = /(^|\/)(node_modules|vendor|dist|build|\.clibaton)\/|\.(min\.js|map|lock)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum)$/;

/** The secret values in an environment worth looking for: long enough, and not a path. */
export function environmentSecrets(env = process.env) {
  return secretValuesFrom(env).filter((v) => v.length >= 12 && !/^([~/.]|[A-Za-z]:[\\/])/.test(v) && !/\s/.test(v));
}

/** Kinds of credential found in one line of text: ["a GitHub token", ...]. Never the value. */
export function credentialsIn(text, secrets = []) {
  const found = [];
  for (const [kind, re] of TOKENS) {
    const m = text.match(re);
    if (m && !PLACEHOLDER.test(m[0])) found.push(kind);
  }
  if (secrets.some((v) => text.includes(v))) found.push("the value of a secret in cli-baton's environment");
  return found;
}

/**
 * Credentials on the lines added between two revisions (or, with `log`, in any commit between them):
 * { refuse: [{ file, line, kind }], review: [{ file, line, kind }] }. Private keys go to review.
 */
export async function addedCredentials(cwd, from, to = "HEAD", { signal, env = process.env, log = false } = {}) {
  const secrets = environmentSecrets(env);
  const refuse = [], review = [];
  for (const l of await addedLines(cwd, from, to, { signal, log, skip: SKIP })) {
    for (const kind of credentialsIn(l.text, secrets)) refuse.push({ file: l.file, line: l.line, kind });
    if (PRIVATE_KEY.test(l.text)) review.push({ file: l.file, line: l.line, kind: "a private key" });
  }
  return { refuse, review };
}

/** "config.js:3 (a GitHub token)", for a prompt or the summary: never the value itself. */
export function describeCredentials(list, max = 5) {
  const shown = list.slice(0, max).map((c) => `${c.file}${c.line ? `:${c.line}` : ""} (${c.kind})`);
  return shown.join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}
