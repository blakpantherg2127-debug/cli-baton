// Sanitize a recorded CLI transcript (NDJSON or JSON) before committing it as a fixture:
// local paths, ids, account data and secrets are replaced with stable placeholders.
//   node scripts/sanitize-fixture.mjs <in> <out>
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRedactor, redactDeep } from "../src/redact.js";

const PLACEHOLDER = {
  cwd: "/work/project", original_cwd: "/work/project", scratchpad_path: "/tmp/scratch", memory_paths: [],
  additional_directories: [], messaging_socket_path: null, powershell_path: null, codexHome: "/home/user/.codex",
  session_id: "00000000-0000-4000-8000-000000000001", uuid: "00000000-0000-4000-8000-0000000000aa",
  request_id: "req_fixture", accountId: "acct_fixture", userAgent: "fixture", credential_expires_at: null,
  conversation_id: "conv_fixture", thread_id: "thread_fixture", threadId: "thread_fixture", email: null
};
const redact = createRedactor({ env: process.env });
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const homes = [homedir(), homedir().replace(/\\/g, "/"), homedir().replace(/\\/g, "\\\\")];

const S = "(?:/|\\\\{1,4})"; // a path separator in any spelling, escaped or not
const TMP_RE = new RegExp(`(?:/home/user|~|[A-Za-z]:${S}Users${S}[^\\\\/"\\s]+)${S}AppData${S}Local${S}Temp${S}[\\w.-]+`, "gi");
const USERS_RE = new RegExp(`[A-Za-z]:${S}(?:Users|Documents and Settings)${S}[^\\\\/"\\s]+`, "gi");

export function scrubString(s) {
  let out = redact(s);
  out = out.replace(TMP_RE, "<tmp>").replace(USERS_RE, "/home/user");
  for (const h of homes) out = out.replace(new RegExp(escapeRe(h), "gi"), "/home/user");
  return out
    .replace(/[A-Za-z]:(?:\\\\|\\|\/)(?:Users|Documents and Settings)(?:\\\\|\\|\/)[^"\s]*/gi, "/home/user/path")
    .replace(/\/(?:Users|home)\/(?!user\b)[^/"\s]+/g, "/home/user")
    .replace(/https:\/\/accounts\.google\.com\/[^"\s]*/g, "https://accounts.google.com/<redacted>");
}

export function scrub(v, key) {
  if (key && Object.hasOwn(PLACEHOLDER, key)) return PLACEHOLDER[key];
  if (typeof v === "string") return scrubString(v);
  if (Array.isArray(v)) return v.map((x) => scrub(x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, k)]));
  return v;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  const [inp, out] = process.argv.slice(2);
  const text = readFileSync(inp, "utf8");
  const lines = text.trim().split(/\r?\n/);
  const jsonl = lines.length > 1 && lines.every((l) => l.trim().startsWith("{"));
  const result = jsonl
    ? lines.map((l) => JSON.stringify(redactDeep(scrub(JSON.parse(l)), redact))).join("\n") + "\n"
    : JSON.stringify(redactDeep(scrub(JSON.parse(text)), redact), null, 1) + "\n";
  writeFileSync(out, result);
  console.log(`sanitized ${lines.length} line(s) -> ${out}`);
}
