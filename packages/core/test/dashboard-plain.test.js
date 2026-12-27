// D-260: work a relay did in a folder without git, on the dashboard: the files, and an "Undo everything" button.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dashboardReport, serveDashboard } from "../src/dashboard.js";
import { writeRelay, readRelay } from "../src/relay.js";
import { startJob, endJob, projectStateDir } from "../src/plain-folder.js";

process.env.CLI_BATON_STATE_DIR = mkdtempSync(join(tmpdir(), "plain-dash-shared-"));
const gw = { env: { HOME: mkdtempSync(join(tmpdir(), "plain-dash-home-")) }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
const token = "plain-token-0123456789abcdef";

async function worked(status = "done") {
  const root = join(mkdtempSync(join(tmpdir(), "plain-dash-")), "recipes");
  mkdirSync(root);
  writeFileSync(join(root, "a.txt"), "a\r\n"); writeFileSync(join(root, "b.txt"), "b\n"); writeFileSync(join(root, ".env"), "K=1\n");
  await startJob(root);
  writeFileSync(join(root, "a.txt"), "new\n"); writeFileSync(join(root, "<img src=x>.txt".replace(/[<>]/g, "'")), "x\n"); writeFileSync(join(root, ".env"), "K=2\n");
  if (status !== "running") await endJob(root);
  writeRelay({ stateDir: projectStateDir(root) }, { version: 1, plain: root, goal: "Make it nicer.", branch: "baton/relay-1", status, pid: process.pid, startedAt: Date.now() - 5000, ...(status === "running" ? {} : { endedAt: Date.now() }), turns: [{ n: 1, target: "aa" }], summary: "Done." });
  return root;
}
/** The page's own script with just enough of a browser around it; `click(selector)` presses a button in "Needs you". */
async function browser(s) {
  const page = await (await fetch(s.url + "/")).text(), els = {};
  const on = {};
  const sandbox = {
    document: { getElementById: (id) => (els[id] ??= { innerHTML: "", textContent: "" }), addEventListener: (type, f) => { on[type] = f; } },
    location: { hash: `#token=${token}`, pathname: "/" }, localStorage: { getItem: () => null, setItem() {} }, history: { replaceState() {} },
    URLSearchParams, Date, Math, Number, String, Object, setInterval: () => 0, navigator: {},
    fetch: (u, o) => fetch(s.url + u, o)
  };
  const run = new Function(...Object.keys(sandbox), `return (async () => { ${page.split("<script>")[1].split("</script>")[0].replace("load().catch", "await load().catch")} })();`);
  await run(...Object.values(sandbox));
  const click = async (cls) => {
    const m = new RegExp(`<button[^>]*class="${cls}"([^>]*)>`).exec(els.needs.innerHTML);
    assert.ok(m, `a ${cls} button in ${els.needs.innerHTML}`);
    const dataset = Object.fromEntries([...m[1].matchAll(/data-([\w-]+)="([^"]*)"/g)].map((x) => [x[1], x[2].replace(/&amp;/g, "&")]));
    const b = { dataset, parentNode: { querySelector: () => null } };
    await on.click({ target: { closest: (sel) => (sel === `button.${cls}` ? b : null) } });
    await new Promise((r) => setTimeout(r, 1500));
  };
  const open = async (yes) => { const k = /data-open="([^"]*)"/.exec(els.needs.innerHTML)[1].replace(/&amp;/g, "&"); on.toggle({ target: { dataset: { open: k }, open: yes } }); };
  return { open, needs: () => els.needs.innerHTML, click };
}

test("finished work shows its files; Undo everything asks once, undoes, and can bring it back; Keep it puts the card away", { timeout: 60000 }, async () => {
  const root = await worked(), s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [root] });
  try {
    const b = await browser(s);
    assert.match(b.needs(), /Make it nicer\.[\s\S]*2 files changed in recipes[\s\S]*Undo everything[\s\S]*Keep it/);
    assert.match(b.needs(), /changed[^<]*a\.txt/);
    assert.match(b.needs(), /not something undo can put back: \.env/);
    assert.doesNotMatch(b.needs(), /branch|merge|baton\/relay|<img/);
    await b.open(true);
    await b.click("undo");
    assert.match(b.needs(), /<details[^>]* open>/, "a list you opened stays open when the page is drawn again");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "new\n", "one click changes nothing yet");
    assert.match(b.needs(), /puts recipes back as it was[\s\S]*Yes, undo it/);
    await b.click("undo-yes");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "a\r\n");
    assert.match(b.needs(), /back as it was before the relay[\s\S]*Bring it back/);
    await b.click("undo"); await b.click("undo-yes");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "new\n");
    await b.click("keep");
    assert.match(b.needs(), /Nothing needs you/);
    assert.ok(readRelay({ stateDir: projectStateDir(root) }).dismissedAt);
  } finally { await s.close(); }
});

test("a file you changed since is named before the undo and kept", { timeout: 60000 }, async () => {
  const root = await worked("stuck"), s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [root] });
  try {
    appendFileSync(join(root, "a.txt"), "mine\n");
    const b = await browser(s);
    await b.click("undo");
    assert.match(b.needs(), /You changed this one since, so it stays as it is[\s\S]*a\.txt/);
    assert.doesNotMatch(b.needs(), /--replace/);
    await b.click("undo-yes");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "new\nmine\n");
  } finally { await s.close(); }
});

test("undo over the network: only with the token, only a folder the dashboard knows, and not while a relay works there", { timeout: 60000 }, async () => {
  const root = await worked("running"), done = await worked(), s = await serveDashboard({ gateway: gw, token, port: 0, cwds: () => [root] });
  const post = async (body, t = token) => { const r = await fetch(s.url + "/undo", { method: "POST", headers: { "content-type": "application/json", ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
  try {
    assert.equal((await post({ project: root }, null)).status, 401);
    assert.equal((await post({ project: done, confirm: true })).status, 404);
    const busy = await post({ project: root, confirm: true });
    assert.equal(busy.status, 409);
    assert.match(busy.reason, /still working/);
    assert.equal(existsSync(join(root, "a.txt")), true);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "new\n");
    const d = await dashboardReport(gw, { cwds: [root], quota: false });
    assert.equal(d.relays[0].branch, null);
  } finally { await s.close(); }
});
