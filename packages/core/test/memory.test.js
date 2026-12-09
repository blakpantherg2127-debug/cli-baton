import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, memoryFor, GENERATED_HEADER, BLOCK_BEGIN } from "../src/memory.js";

function project(src, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cligw-mem-"));
  if (src != null) { mkdirSync(join(dir, ".clibaton")); writeFileSync(join(dir, ".clibaton", "memory.md"), src); }
  for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
  return { dir, store: new MemoryStore({ cwd: dir, stateDir: join(dir, ".clibaton") }) };
}
const SRC = "# Memory\nUse pnpm.\n<!-- only: claude -->\nClaude-only line.\n<!-- end -->\n<!-- only: codex, gemini -->\nOthers line.\n<!-- end -->\n";

test("per-tool sections", () => {
  assert.equal(memoryFor(SRC, null), "# Memory\nUse pnpm.");
  assert.match(memoryFor(SRC, "claude"), /Claude-only line/);
  assert.doesNotMatch(memoryFor(SRC, "claude"), /Others line/);
  assert.match(memoryFor(SRC, "gemini"), /Others line/);
});

test("render creates, updates generated files, never overwrites hand-written ones", async () => {
  const { dir, store } = project(SRC, { "AGENTS.md": "# mine\nkeep me\n" });
  const r1 = store.render();
  assert.deepEqual(r1.map((r) => r.action), ["created", "skipped", "created"]);
  assert.equal(r1[1].code, "MEMORY_CONFLICT");
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), "# mine\nkeep me\n");
  assert.ok(readFileSync(join(dir, "CLAUDE.md"), "utf8").startsWith(GENERATED_HEADER));
  assert.deepEqual(store.render().map((r) => r.action), ["unchanged", "skipped", "unchanged"]);
  writeFileSync(join(dir, ".clibaton", "memory.md"), SRC + "\nNew fact.\n");
  assert.deepEqual(store.render({ dryRun: true }).map((r) => r.action), ["would-updated", "skipped", "would-updated"]);
  assert.deepEqual(store.render().map((r) => r.action), ["updated", "skipped", "updated"]);
  const b = store.render({ block: true });
  assert.equal(b[1].action, "block-added");
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  assert.ok(agents.startsWith("# mine\nkeep me\n") && agents.includes(BLOCK_BEGIN) && agents.includes("New fact."));
  writeFileSync(join(dir, ".clibaton", "memory.md"), SRC + "\nNewer fact.\n");
  assert.equal(store.render({ block: true })[1].action, "updated");
  assert.ok(readFileSync(join(dir, "AGENTS.md"), "utf8").startsWith("# mine\nkeep me\n"));
  assert.ok(store.api().status().every((s) => s.state.endsWith("current")));
});

test("inject text; missing source", async () => {
  const { store } = project(SRC);
  assert.equal(await store.injectText(), "# Memory\nUse pnpm.");
  const { store: none, dir } = project(null);
  assert.equal(await none.injectText(), null);
  assert.throws(() => none.render(), (e) => e.code === "CONFIG_INVALID");
  assert.ok(!existsSync(join(dir, "CLAUDE.md")));
  assert.throws(() => project(SRC).store.render({ tools: ["vim"] }), (e) => e.code === "INVALID_REQUEST");
});
