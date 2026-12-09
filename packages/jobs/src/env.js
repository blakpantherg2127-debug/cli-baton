// Environment access and redaction (shared redactor from cli-baton).
import { createRedactor } from "cli-baton";

export function getEnv(name, fallback = undefined) {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

let redactor = null;
export function redact(text) {
  redactor ??= createRedactor({ env: process.env });
  return redactor(text);
}
