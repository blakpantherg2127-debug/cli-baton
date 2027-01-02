// `cli-baton report`: an opt-in, redacted bug-report bundle. It contains versions, what each
// installed CLI supports, target states, quota windows and (only if asked) one session, all
// redacted. It is printed in full before anything is saved, and it is never sent anywhere.
import { homedir, platform, release, arch } from "node:os";
import { basename } from "node:path";
import { redactDeep } from "./redact.js";
import { VERSION } from "./version.js";

const RELEVANT_ENV = ["CLAUDE_BIN", "CODEX_BIN", "CODEX_JS", "AGY_BIN", "GEMINI_CLI_BIN", "ANTHROPIC_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL", "OLLAMA_HOST", "CLI_BATON_TOKEN"];

/** Builds the bundle. Every string goes through the redactor and the home-path scrubber. */
export async function buildReport(gw, { sessionId, version = VERSION, lastCrash = null } = {}) {
  const home = homedir();
  const scrubPath = (s) => {
    let out = String(s);
    for (const h of [home, home.replace(/\\/g, "/")]) out = out.split(h).join("~");
    return out.replace(/[A-Za-z]:\\Users\\[^\\\s"]+/gi, "~").replace(/\/(?:Users|home)\/[^/\s"]+/g, "~");
  };
  const clean = (v) => {
    const r = redactDeep(v, gw.redact);
    return JSON.parse(JSON.stringify(r, (k, x) => (typeof x === "string" ? scrubPath(x) : x)));
  };
  const doctor = (await gw.doctor()).map((d) => ({ adapter: d.adapter, installed: d.installed, version: d.version ?? null, bin: d.bin ? basename(d.bin) : null, selected: d.selected ?? null, drivers: d.drivers, features: d.features, reason: d.reason }));
  const status = gw.status();
  const quota = (await gw.quota({ refresh: false })).map((q) => ({ provider: q.provider, allowed: q.snapshot?.allowed ?? null, source: q.snapshot?.source ?? null, windows: (q.snapshot?.windows ?? []).map((w) => ({ name: w.name, usedPercent: w.usedPercent, resetsAt: w.resetsAt })), cooldowns: q.cooldowns.map((c) => ({ target: c.target, until: c.until, code: c.code ?? null, reason: c.reason ?? null })) }));
  const report = {
    kind: "cli-baton bug report",
    generatedAt: new Date().toISOString(),
    cliBaton: version,
    node: process.versions.node,
    os: { platform: platform(), release: release(), arch: arch() },
    envVarsSet: RELEVANT_ENV.filter((k) => gw.env[k]),
    targets: Object.values(gw.config.targets).map((t) => ({ id: t.id, adapter: t.adapter, model: t.model ?? null, provider: t.provider, driver: t.driver ?? null })),
    aliases: Object.values(gw.config.aliases).map((a) => ({ alias: a.name, targets: a.targets })),
    doctor,
    states: status.targets.map((t) => ({ target: t.target, state: t.state, code: t.code ?? null, until: t.until ?? null, reason: t.reason ?? null })),
    quota
  };
  if (sessionId) report.session = gw.sessions.export(sessionId, { stripPaths: true });
  // The newest unexpected crash (D-210), already redacted when saved; redacted again here with this gateway's secrets.
  if (lastCrash) report.lastCrash = lastCrash;
  return clean(report);
}

/** Lines that look like they might still be personal, for a final warning. */
export function suspiciousLines(text) {
  return String(text).split("\n").filter((l) => /@[\w-]+\.[a-z]{2,}|\b(?:sk|ghp|xox)[a-z]?[-_][A-Za-z0-9]{8,}|AIza[0-9A-Za-z_-]{10,}/.test(l) && !/<redacted>/.test(l)).slice(0, 5);
}
