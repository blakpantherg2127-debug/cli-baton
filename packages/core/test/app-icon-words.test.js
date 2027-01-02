// Every mood the page can be in (src/app-view.js) has its own words by the icon in both apps, and the same words:
// the Mac's icon looked for moods called "needs" and "working", which the page never sends, so it never showed
// that an agent needed you.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");

const moods = () => [...new Set([...read("packages/core/src/app-view.js").matchAll(/\bmood(?: = |: )"([a-z-]+)"/g)].map((m) => m[1]))].sort();

function windowsWords() {
  const src = read("windows/app/CliBatonApp.cs");
  const body = src.slice(src.indexOf("public static string Tip(string mood)"));
  const ret = body.slice(body.indexOf("return"), body.indexOf(";", body.indexOf("return")));
  const words = {};
  for (const m of ret.matchAll(/((?:mood == "[a-z-]+"\s*(?:\|\|\s*)?)+)\?\s*"([^"]+)"/g)) {
    for (const k of m[1].matchAll(/"([a-z-]+)"/g)) words[k[1]] = m[2];
  }
  return words;
}

function macWords() {
  const src = read("mac/app/main.swift");
  const body = src.slice(src.indexOf("static func words(_ mood: String) -> String {"));
  const sw = body.slice(0, body.indexOf("default:"));
  const words = {};
  for (const m of sw.matchAll(/case ((?:"[a-z-]+",?\s*)+): return "([^"]+)"/g)) {
    for (const k of m[1].matchAll(/"([a-z-]+)"/g)) words[k[1]] = m[2];
  }
  return words;
}

test("every mood of the page has words by the icon, on Windows and on a Mac", () => {
  const all = moods();
  assert.ok(all.length >= 10, `moods found in app-view.js: ${all}`);
  const win = windowsWords(), mac = macWords();
  assert.deepEqual(all.filter((m) => !win[m]), [], "moods with no words in the Windows app");
  assert.deepEqual(all.filter((m) => !mac[m]), [], "moods with no words in the Mac app");
});

test("the two apps say the same words for each mood", () => {
  const win = windowsWords(), mac = macWords();
  for (const m of moods()) assert.equal(mac[m], win[m], m);
});

test("the Mac's icon marks the moods the page sends, and no others", () => {
  const src = read("mac/app/main.swift");
  const img = src.slice(src.indexOf("static func image(_ mood: String) -> NSImage {"), src.indexOf("static func words("));
  const named = [...img.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
  const all = moods();
  assert.deepEqual(named.filter((m) => !all.includes(m)), [], "moods the page never sends");
  for (const m of ["needs-you", "failed", "running", "waiting", "paused", "offline"]) assert.ok(named.includes(m), m);
});
