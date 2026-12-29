// D-333: the app's first start says which agents it found, which need signing in, whether git is
// missing and where to get it, and offers one switch: take over by itself at a limit, off until you
// choose. Words for someone who never opens a terminal: no command to paste, a link to each download.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstStart } from "../src/app-view.js";
import { serveDashboard } from "../src/dashboard.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const row = (adapter, found, signedIn = null) => ({ adapter, found, signedIn });

test("two agents signed in and git: ready, and said so plainly", () => {
  const v = firstStart({ agents: [row("claude", true, true), row("codex", true, true)], git: true, takeover: false });
  assert.equal(v.ready, true);
  assert.match(v.summary, /^You're ready\./);
  assert.deepEqual(v.agents.map((a) => [a.name, a.state]), [["Claude Code", "ready"], ["Codex", "ready"]]);
  assert.equal(v.git, null);
});

test("an agent installed but not signed in says how, without a command", () => {
  const v = firstStart({ agents: [row("claude", true, true), row("codex", true, false)], git: true });
  const codex = v.agents.find((a) => a.name === "Codex");
  assert.equal(codex.state, "signed-out");
  assert.equal(codex.line, "Installed, not signed in. Open Codex and sign in, then check again.");
  assert.match(v.summary, /^One agent is ready\./);
  for (const a of v.agents) assert.doesNotMatch(a.line, /`|--|npm |auth login/);
});

test("a missing agent gets its download page, and git its own when it is missing", () => {
  const v = firstStart({ agents: [row("claude", false), row("codex", false)], git: false });
  assert.equal(v.ready, false);
  assert.match(v.summary, /^No agent is ready yet\./);
  assert.deepEqual(v.agents.find((a) => a.name === "Claude Code").link, { label: "Get the Claude app", url: "https://claude.com/download" });
  assert.equal(v.agents.find((a) => a.name === "Codex").link.url, "https://developers.openai.com/codex/app");
  assert.match(v.git.line, /git/i);
  assert.equal(v.git.link.url, "https://git-scm.com/downloads/win");
});

test("an agent whose sign-in can't be read isn't called signed in", () => {
  const v = firstStart({ agents: [row("claude", true, null)], git: true });
  assert.equal(v.agents[0].state, "unknown");
  assert.equal(v.agents[0].line, "Installed. Whether it is signed in couldn't be read.");
});

test("/setup.json and /setup-done: what the first start shows, and marking it seen; token only", async () => {
  const shared = tmp("first-shared-");
  const gw = { env: { HOME: tmp("first-home-"), CLI_BATON_CONFIG_DIR: tmp("first-cfg-") }, stateDir: null, sharedDir: shared, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [{ adapter: "claude", found: false, targets: [] }, { adapter: "codex", found: false, targets: [] }, { adapter: "opencode", found: false, targets: [] }] };
  const token = "first-start-token-0123456789";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [] });
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  try {
    assert.equal((await fetch(s.url + "/setup.json")).status, 401);
    const d = await (await fetch(s.url + "/setup.json", { headers: h })).json();
    assert.deepEqual(d.agents.map((a) => a.adapter), ["claude", "codex"], "the agents a relay works with, not every adapter looked for");
    assert.equal(typeof d.git, "boolean");
    assert.equal(d.seen, false);
    assert.equal(d.takeover, false);
    assert.equal((await fetch(s.url + "/setup-done", { method: "POST", headers: h, body: "{}" })).status, 200);
    assert.equal(existsSync(join(shared, "setup.json")), true);
    assert.equal((await (await fetch(s.url + "/setup.json", { headers: h })).json()).seen, true);
  } finally { await s.close(); }
});
