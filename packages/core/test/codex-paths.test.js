// Files a Codex session edited, however its patch spells them (D-305).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromCodexRollout } from "../src/spec.js";

const files = (input, name = "exec") => fromCodexRollout([
  { type: "session_meta", payload: { id: "x", cwd: "C:\\shop" } }, { type: "response_item", payload: { type: "custom_tool_call", name, call_id: "c", input } }
].map((r, i) => JSON.stringify({ timestamp: `2026-12-28T10:00:0${i}.000Z`, ...r })).join("\n")).filter((r) => r.type === "file").map((r) => r.path);

test("a Windows path with backslashes is read whole", () => {
  // As Codex 0.180.0 writes it: the patch is a string in the code of an exec call, so everything is escaped.
  assert.deepEqual(files(String.raw`const patch = "*** Begin Patch\n*** Update File: C:\\shop\\src\\new\\rates.js\n@@\n-a\n+b\n*** Add File: C:\\shop\\n.js\n+c\n*** End Patch"; await tools.apply_patch(patch);`), ["C:\\shop\\src\\new\\rates.js", "C:\\shop\\n.js"]);
  assert.deepEqual(files("*** Begin Patch\n*** Update File: C:\\shop\\src\\rates.js\n@@\n-a\n+b\n*** Delete File: src\\old.js\n*** End Patch", "apply_patch"), ["C:\\shop\\src\\rates.js", "C:\\shop/src\\old.js"], "a patch as it is");
  assert.deepEqual(files("const patch = `*** Begin Patch\n*** Update File: C:\\\\shop\\\\a.js\n*** End Patch`;"), ["C:\\shop\\a.js"], "in a template string");
});

test("forward slashes and relative paths as before", () => {
  assert.deepEqual(files(String.raw`"*** Begin Patch\n*** Update File: C:/shop/src/a.js\n@@\n*** Add File: src/my page.js\n+x\n*** End Patch"`), ["C:/shop/src/a.js", "C:\\shop/src/my page.js"]);
});
