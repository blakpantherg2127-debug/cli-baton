// The dashboard on a phone (D-190): at 640 pixels wide or less, "Needs you" comes first, buttons
// fill the width and are at least 44 pixels tall, and tables become stacked rows, so nothing
// scrolls sideways. A static check of the page's own CSS and markup: no browser runs here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveDashboard } from "../src/dashboard.js";

const TOKEN = "layout-token-0123456789abcdef";
async function page() {
  const gw = { env: { HOME: mkdtempSync(join(tmpdir(), "layout-home-")) }, stateDir: null, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const s = await serveDashboard({ gateway: gw, token: TOKEN, port: 0, cwds: () => [] });
  try { return await (await fetch(s.url + "/")).text(); } finally { await s.close(); }
}
/** The body of the first `@media (max-width:640px)` block, by matching braces. */
function phoneCss(html) {
  const css = html.split("<style>")[1].split("</style>")[0];
  const i = css.indexOf("@media (max-width:640px)");
  assert.ok(i >= 0, "a phone media query");
  let depth = 0, start = css.indexOf("{", i);
  for (let j = start; j < css.length; j++) {
    if (css[j] === "{") depth++;
    else if (css[j] === "}" && --depth === 0) return { all: css, phone: css.slice(start + 1, j) };
  }
  throw new Error("unclosed media query");
}
/** The declarations of every rule whose selector list includes `sel`, inside `css`, joined. */
function rule(css, sel) {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  const found = [];
  let m;
  while ((m = re.exec(css))) if (m[1].split(",").map((x) => x.trim()).includes(sel)) found.push(m[2]);
  return found.length ? found.join(";") : null;
}

test("phone layout: the page scales to the device, and Needs you is the first section", async () => {
  const html = await page();
  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
  const sections = [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
  assert.equal(sections[0], "Needs you");
});

test("phone layout: buttons are full-width and at least 44 pixels tall; copy buttons are hidden", async () => {
  const { phone } = phoneCss(await page());
  const b = rule(phone, ".act button");
  assert.ok(b, "a rule for the cards' buttons");
  assert.match(b, /min-height:44px/);
  assert.match(b, /width:100%/);
  assert.match(b, /display:block/);
  for (const sel of ["#pairbox button", "#devices button"]) assert.equal(rule(phone, sel), b, `${sel} gets the same`);
  assert.match(rule(phone, "button.copy"), /display:none/);
});

test("phone layout: tables become stacked rows that fit the screen, each cell labelled", async () => {
  const html = await page();
  const { phone, all } = phoneCss(html);
  for (const sel of ["table", "tr", "td"]) {
    const r = rule(phone, sel);
    assert.ok(r && /display:block/.test(r) && /max-width:100%/.test(r), `${sel} is a block no wider than the screen`);
  }
  assert.match(rule(phone, "th"), /display:none/);
  assert.match(rule(phone, "td[data-label]::before"), /content:attr\(data-label\)/);
  assert.match(rule(phone, "td"), /overflow-wrap:anywhere/, "a long folder or branch name wraps");
  // Nothing in the page's CSS asks for more width than a phone has.
  for (const m of all.matchAll(/(?<![-\w])(min-)?width:(\d+)px/g)) assert.ok(Number(m[2]) <= 320, `width ${m[0]} fits a phone`);
  assert.doesNotMatch(phone, /white-space:nowrap/);
  assert.match(rule(phone, ".st"), /white-space:normal/, "a status can wrap on a phone");

  // The script names each cell after its column, and skips rows that span (they'd be mislabelled).
  const src = html.split("<script>")[1].split("</script>")[0];
  const start = src.indexOf("function labelCells"), fn = src.slice(start, src.indexOf("\n", start));
  const cell = (tag) => { const c = { tagName: tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }; return c; };
  const head = [cell("TH"), cell("TH")], full = [cell("TD"), cell("TD")], short = [cell("TD")];
  head[0].textContent = "agent"; head[1].textContent = "state";
  const table = { querySelectorAll: () => head, rows: [{ cells: head }, { cells: full }, { cells: short }] };
  new Function("document", `${fn}; labelCells();`)({ querySelectorAll: () => [table] });
  assert.deepEqual(full.map((c) => c.attrs["data-label"]), ["agent", "state"]);
  assert.deepEqual(short[0].attrs, {});
  assert.deepEqual(head[0].attrs, {});
});
