// Milestone 8: the redacted bug-report bundle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createGateway } from "../src/index.js";
import { fakeAdapter } from "../src/testing/index.js";
import { buildReport, suspiciousLines } from "../src/report.js";

test("report: versions, tools, states and quota; no secrets, no home paths, env names only", async () => {
  const secret = ["sk", "proj", "reportSECRET0123456789abcd"].join("-");
  const envKey = ["AI", "za", "ReportKey0123456789abcdefghij"].join("");
  const a = fakeAdapter({ id: "fa", respond: () => `done; the key was ${secret}; home is ${homedir()}` });
  const gw = await createGateway({ config: { targets: { t: { adapter: "fa", provider: "acme" } } }, adapters: [a], detect: false, stateDir: mkdtempSync(join(tmpdir(), "clibaton-rep-")), sharedStateDir: false, env: { GEMINI_API_KEY: envKey, PATH: process.env.PATH } });
  await gw.run("@t", `remember ${secret} in ${join(homedir(), "projects", "secret-app")}`, { sessionId: "s" });
  gw.state.recordQuota({ provider: "acme", source: "test", at: Date.now(), allowed: true, windows: [{ name: "5h", usedPercent: 50, resetsAt: Date.now() + 1000 }], accountId: "acct-should-not-matter" });
  const r = await buildReport(gw, { sessionId: "s" });
  const text = JSON.stringify(r);
  assert.equal(r.kind, "cli-baton bug report");
  assert.equal(r.cliBaton, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  assert.ok(r.node && r.os.platform);
  assert.deepEqual(r.envVarsSet, ["GEMINI_API_KEY"], "names only");
  assert.ok(!text.includes(envKey), "env secret value never included");
  assert.ok(!text.includes(secret), "secret in a session is redacted");
  assert.ok(!text.includes(homedir()) && !text.includes(homedir().replace(/\\/g, "\\\\")), "home path scrubbed");
  assert.ok(text.includes("cli-baton/session/1"), "the requested session is included");
  assert.equal(r.quota.find((q) => q.provider === "acme").windows[0].usedPercent, 50);
  assert.ok(!("accountId" in r.quota[0]));
  assert.deepEqual(suspiciousLines("ok\ncontact me at person@example.com\n<redacted> sk-xyz"), ["contact me at person@example.com"]);
  await gw.close();
});
