// D-333: the app's first start says which agents it found, which need signing in, whether git is
// missing and where to get it, and offers one switch: take over by itself at a limit, off until you
// choose. Words for someone who never opens a terminal: no command to paste, a link to where each agent
// comes from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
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
  assert.equal(v.agents.find((a) => a.name === "Codex").link.url, "https://learn.chatgpt.com/docs/windows/windows-app");
  assert.match(v.git.line, /git/i);
  assert.equal(v.git.link.url, "https://git-scm.com/install/windows");
});

test("on a Mac, a missing Codex and Git get the Mac's download pages, not Windows' (D-382)", () => {
  const v = firstStart({ agents: [row("claude", false), row("codex", false)], git: false, system: "darwin" });
  assert.deepEqual(v.agents.find((a) => a.name === "Claude Code").link, { label: "Get the Claude app", url: "https://claude.com/download" });
  assert.deepEqual(v.agents.find((a) => a.name === "Codex").link, { label: "Get the Codex app", url: "https://chatgpt.com/codex" });
  assert.deepEqual(v.git.link, { label: "Get Git for a Mac", url: "https://git-scm.com/install/mac" });
  for (const x of [...v.agents.map((a) => a.link), v.git.link]) assert.doesNotMatch(`${x.label} ${x.url}`, /windows/i);
});

test("the page speaks to a Mac window too: WKWebView's messages, and a Mac's words for starting at login (D-382)", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.match(page, /window\.webkit\?\.messageHandlers\?\.cliBaton/, "the Mac window's message handler");
  assert.match(page, /window\.cliBatonHost = /, "how the Mac window answers the page");
  assert.match(page, /"Open at login"/);
  // Done at the end of the first start is when a Mac asks whether cli-baton's notifications may show (D-396).
  assert.match(page, /api\("\/setup-done", \{\}\);[^\n]*host\?\.postMessage\(\{ type: "notifications-ask" \}\)/);
  assert.match(page, /!setupInfo\.seen\) go\("first"\); else if \(setupInfo && !setupInfo\.error\) host\?\.postMessage\(\{ type: "notifications-ask" \}\)/, "also after the terminal, with no welcome");
  // The window can go to any page of the bar (the page it was on comes back after it was let go), and nowhere else.
  assert.match(page, /m\.type === "go" && barPages\(\)\.includes\(m\.page\)/, "the window goes only to a page the bar has");
  assert.match(page, /Waits in the menu bar from when you log in/);
  for (const line of page.split("\n").filter((l) => /"Start with Windows"|Windows' version|by the clock from/.test(l))) assert.match(line, /onMac/, line.trim().slice(0, 120));
});

test("every agent on the computer has a row; of the others, the easiest to get and Antigravity, and one line for the rest (D-399)", () => {
  // The Claude and Codex apps carry a copy cli-baton finds (D-262); Antigravity's app alone isn't enough, which its
  // row says. Those rows stay, with where to get them.
  const none = firstStart({ agents: ["claude", "codex", "gemini-cli", "agy", "opencode", "pi"].map((a) => row(a, false)), git: true });
  assert.deepEqual(none.agents.map((a) => a.adapter), ["claude", "codex", "agy"]);
  for (const a of none.agents) assert.match(a.link.url, /^https:\/\//, a.name);
  assert.deepEqual(none.agents.filter((a) => /app brings it/.test(a.line)).map((a) => a.adapter), ["claude", "codex"]);
  assert.equal(none.agents.find((a) => a.adapter === "agy").line, "Not on this computer. The Antigravity app alone isn't enough: its page shows how to install the Antigravity CLI. Then sign in and check again.");
  assert.equal(none.also, "cli-baton also works with Gemini CLI, OpenCode and Pi.");
  // Found, each has its row, also one not signed in: OpenCode and Pi get tasks once they are added, never "ready" before.
  const found = firstStart({ agents: [row("claude", false), row("codex", false), row("gemini-cli", true, true), row("agy", true, false), row("opencode", true), row("pi", true)], git: true });
  assert.deepEqual(found.agents.map((a) => [a.adapter, a.state]), [["claude", "missing"], ["codex", "missing"], ["gemini-cli", "ready"], ["agy", "signed-out"], ["opencode", "add"], ["pi", "add"]]);
  assert.equal(found.agents.find((a) => a.adapter === "opencode").line, "Installed. It gets tasks once you add it on the Agents page.");
  assert.equal(found.also, null);
  assert.match(found.summary, /^One agent is ready\./, "OpenCode and Pi don't count until they are added");
});

test("only OpenCode or Pi there: that it is installed and how to add it; once added, it counts as ready", () => {
  const only = firstStart({ agents: [row("claude", false), row("codex", false), row("opencode", true)], git: true });
  assert.equal(only.summary, "OpenCode is installed. Add it on the Agents page, and cli-baton gives it tasks.");
  const both = firstStart({ agents: [row("opencode", true), row("pi", true)], git: true });
  assert.equal(both.summary, "OpenCode and Pi are installed. Add them on the Agents page, and cli-baton gives them tasks.");
  const added = firstStart({ agents: [row("claude", false), { ...row("opencode", true), added: true }], git: true });
  assert.deepEqual(added.agents.find((a) => a.adapter === "opencode").state, "ready");
  assert.match(added.summary, /^One agent is ready\./);
});

test("\"cli-baton notices\" names every agent that is there", () => {
  const v = firstStart({ agents: [row("claude", true, true), row("gemini-cli", true, true), row("agy", true, true)], git: true });
  assert.equal(v.summary, "You're ready. When Claude Code, Gemini CLI or Antigravity stops at its limit, cli-baton notices.");
  assert.equal(firstStart({ agents: [row("gemini-cli", true, true), { ...row("pi", true), added: true }], git: true }).summary, "You're ready. When Gemini CLI or Pi stops at its limit, cli-baton notices.");
  // Its limit is noticed before it is given any work.
  assert.equal(firstStart({ agents: [row("claude", true, true), row("codex", true, true), row("opencode", true)], git: true }).summary, "You're ready. When Claude Code, Codex or OpenCode stops at its limit, cli-baton notices.");
  assert.equal(firstStart({ agents: [row("claude", true, true), row("opencode", true)], git: true }).summary, "One agent is ready. Add OpenCode on the Agents page too, then one can finish the work when another is at its limit.");
});

test("an agent whose sign-in can't be read isn't called signed in", () => {
  const v = firstStart({ agents: [row("claude", true, null)], git: true });
  assert.equal(v.agents[0].state, "unknown");
  assert.equal(v.agents[0].line, "Installed. Whether it is signed in couldn't be read: open it and check that you are signed in.");
});

test("the takeover switch says it is off until you turn it on only while it is off", () => {
  assert.match(firstStart({ agents: [], git: true, takeover: false }).takeoverLine, /Off until you turn it on\.$/);
  assert.doesNotMatch(firstStart({ agents: [], git: true, takeover: true }).takeoverLine, /Off/);
});

test("/setup.json says what the watcher does: a startup entry with --relay counts as takeover on, as in Settings", async () => {
  const env = { HOME: tmp("first-home-"), CLI_BATON_CONFIG_DIR: tmp("first-cfg-") };
  const { loginItem } = await import("../src/autostart.js");
  const item = loginItem({ env, args: ["--relay"] });
  mkdirSync(dirname(item.file), { recursive: true });
  writeFileSync(item.file, item.content);
  const gw = { env, stateDir: null, sharedDir: tmp("first-shared-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] };
  const token = "first-start-token-0123456789";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [] });
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  try {
    const setup = await (await fetch(s.url + "/setup.json", { headers: h })).json();
    const settings = await (await fetch(s.url + "/settings.json", { headers: h })).json();
    const shown = settings.settings.find((x) => x.name === "takeover").value;
    assert.equal(shown, true, "Settings counts the startup entry");
    assert.equal(setup.takeover, shown, "the first start shows the same answer as Settings");
  } finally { await s.close(); }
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
    assert.deepEqual(d.agents.map((a) => a.adapter), ["claude", "codex", "opencode"], "every agent cli-baton can use, OpenCode too (D-399), not every adapter looked for");
    assert.equal(typeof d.git, "boolean");
    assert.equal(d.seen, false);
    assert.equal(d.takeover, false);
    assert.equal(d.system, process.platform, "which system it runs on, so the page links to the right downloads (D-382)");
    assert.equal((await fetch(s.url + "/setup-done", { method: "POST", headers: h, body: "{}" })).status, 200);
    assert.equal(existsSync(join(shared, "setup.json")), true);
    assert.equal((await (await fetch(s.url + "/setup.json", { headers: h })).json()).seen, true);
  } finally { await s.close(); }
});

test("a damaged settings file is in the report, and the app's Start over replaces it, keeping the old one; token only", async () => {
  const env = { HOME: tmp("broken-home-"), CLI_BATON_CONFIG_DIR: tmp("broken-cfg-") };
  writeFileSync(join(env.CLI_BATON_CONFIG_DIR, "settings.json"), "{ not json");
  const gw = { env, stateDir: null, sharedDir: tmp("broken-shared-"), status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} }, detected: [] };
  const token = "broken-settings-token-0123456789";
  const s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [] });
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  try {
    const r = await (await fetch(s.url + "/dashboard.json", { headers: h })).json();
    assert.equal(r.settingsUnreadable?.file, join(env.CLI_BATON_CONFIG_DIR, "settings.json"));
    assert.equal(r.settingsUnreadable?.why, "it isn't valid JSON");
    assert.equal((await fetch(s.url + "/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resetAll: true }) })).status, 401);
    const done = await (await fetch(s.url + "/settings", { method: "POST", headers: h, body: JSON.stringify({ resetAll: true }) })).json();
    assert.equal(done.ok, true);
    assert.equal(existsSync(join(env.CLI_BATON_CONFIG_DIR, "settings.json.unreadable")), true, "the old file is kept beside it");
    assert.equal((await (await fetch(s.url + "/dashboard.json", { headers: h })).json()).settingsUnreadable, null);
  } finally { await s.close(); }
});
