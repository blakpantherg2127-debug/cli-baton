// Job runner settings: notification channels and the default playbooks. Override with
// ./clibaton.jobs.yaml ({ notify: {...}, playbooks: [...] }); job specs can add their own rules.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";

export const DEFAULT_PLAYBOOKS = [
  { name: "routes-exhausted", match: { class: "exhausted" }, action: "retry-later", after_minutes: 30, reason: "all routes cooling or over budget" },
  { name: "auth", match: { class: "auth" }, action: "pause", reason: "auth expired or balance empty" },
  { name: "bad-output", match: { class: "bad-output" }, action: "retry-later", after_minutes: 1, max_attempts: 3, then: "fail", reason: "invalid output from every target" },
  { name: "gateway-down", match: { class: "gateway" }, action: "retry-later", after_minutes: 1, max_attempts: 30, then: "pause", reason: "cli-baton server unreachable" },
  { name: "default", match: {}, action: "retry-later", after_minutes: 5, max_attempts: 5, then: "fail", reason: "unexpected error" }
];

export function loadConfig(cwd = process.cwd()) {
  const path = join(cwd, "clibaton.jobs.yaml");
  const user = existsSync(path) ? YAML.parse(readFileSync(path, "utf8")) ?? {} : {};
  return {
    gateway: { notify: { channels: ["log", "toast"], consecutive_failures: 5, ...(user.notify ?? {}) } },
    playbooks: [...(user.playbooks ?? []), ...DEFAULT_PLAYBOOKS]
  };
}
