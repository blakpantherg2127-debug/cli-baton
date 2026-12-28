// The QR code a phone scans to open and pair the dashboard (D-300). The five codes pinned here were
// compared square by square with another QR maker's, and read back with a QR reader, when they were made.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { qrGrid, qrText, qrSvg } from "../src/qr.js";
import { pairLink } from "../src/remote-access.js";

const ADDRESS = "http://192.168.1.20:4120/#pair=012345";

test("QR codes of every size this makes are the ones another maker and a reader agreed on", () => {
  for (const [text, size, sum] of [
    ["hi", 21, "97314de84ccfecea"],
    ["http://10.0.0.5:4120/", 25, "0296ac7231067a0e"],
    [ADDRESS, 29, "56f2715ce272f305"],
    ["https://box.tail1234.ts.net:8443/#pair=012345&a=longer-one", 33, "d9e5dd6c7661dba1"],
    ["http://[fd12:3456:789a:1:abcd:ef01:2345:6789]:4120/#pair=012345" + "x".repeat(20), 37, "4a8cef4a4b235723"]
  ]) {
    const g = qrGrid(text);
    assert.equal(g.length, size, text);
    assert.equal(createHash("sha256").update(g.map((r) => r.map(Number).join("")).join("\n")).digest("hex").slice(0, 16), sum, text);
  }
});

test("a QR code for the terminal is black on white with a white edge; one that would be too long is left out", () => {
  const lines = qrText(ADDRESS).split("\n");
  assert.equal(lines.length, 19);
  for (const l of lines) assert.match(l, /^\x1b\[38;5;16;48;5;231m {4}[ █▀▄]{29} {4}\x1b\[0m$/);
  assert.match(lines[0], /m {37}\x1b/);
  assert.match(qrSvg(ADDRESS), /^<svg class="qr" viewBox="0 0 37 37"/);
  assert.equal(qrGrid("x".repeat(106)).length, 37);
  for (const f of [qrGrid, qrText, qrSvg]) assert.equal(f("x".repeat(107)), null);
});

test("the link in the code: the https address when there is one, and the code after the #, where no server sees it", () => {
  assert.equal(pairLink(["http://192.168.1.20:4120/"], "012345"), ADDRESS);
  assert.equal(pairLink(["http://192.168.1.20:4120/", "https://box.tail1234.ts.net/"], "012345"), "https://box.tail1234.ts.net/#pair=012345");
  assert.equal(new URL(pairLink(["http://192.168.1.20:4120/"], "012345")).search, "");
  assert.equal(pairLink([], "012345"), null);
});
