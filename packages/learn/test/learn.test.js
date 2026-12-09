import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway } from "cli-baton";
import { fakeAdapter } from "cli-baton/testing";
import { attachLearning, normalizeRating } from "../src/index.js";

async function setup(learning = {}) {
  const a = fakeAdapter({ id: "fa", respond: () => "answer from A" });
  const b = fakeAdapter({ id: "fb", respond: () => "answer from B" });
  const gw = await createGateway({ config: { targets: { A: { adapter: "fa" }, B: { adapter: "fb" } }, aliases: { best: ["A", "B"] } }, adapters: [a, b], detect: false, stateDir: false, sharedStateDir: false, env: {} });
  let seed = 7;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const learn = attachLearning(gw, { path: join(mkdtempSync(join(tmpdir(), "cligw-learn-")), "learn.db"), learning: { exploration: 0, ...learning }, rng });
  return { gw, learn };
}

test("ratings reorder a slice; other slices keep the config order; no evidence, no reorder", async () => {
  const { gw, learn } = await setup();
  const r0 = await gw.run("best", "hi", { tags: { slice: "fr" } });
  assert.equal(r0.target, "A");
  // You rate what you get: answers from A are bad, answers from B are good.
  for (let i = 0; i < 8; i++) {
    const r = await gw.run("best", `q${i}`, { tags: { slice: "fr" } });
    learn.feedback(r.requestId, r.target === "A" ? -2 : 2);
  }
  const after = await gw.run("best", "hi again", { tags: { slice: "fr" } });
  assert.equal(after.target, "B");
  const other = await gw.run("best", "hello", { tags: { slice: "de" } });
  assert.equal(other.target, "A", "slices are independent");
  const board = learn.scoreboard({ alias: "best" });
  assert.ok(board.some((r) => r.slice === "fr" && r.target === "A" && r.user.n >= 1));
  learn.detach();
  await gw.close();
});

test("rating scales and errors", async () => {
  assert.deepEqual(normalizeRating(2), { scale: "pm2", score: 1 });
  assert.deepEqual(normalizeRating(5), { scale: "5", score: 1 });
  assert.deepEqual(normalizeRating(1, "5"), { scale: "5", score: -1 });
  assert.throws(() => normalizeRating(9, "pm2"), (e) => e.code === "INVALID_REQUEST");
  const { gw, learn } = await setup();
  assert.throws(() => learn.feedback("cg-nope", 1), (e) => e.code === "INVALID_REQUEST");
  learn.detach();
  await gw.close();
});

test("exploration runs at about the configured rate and is reported", async () => {
  const { gw, learn } = await setup({ exploration: 0.2 });
  let explored = 0;
  for (let i = 0; i < 400; i++) { const r = await gw.run("best", `x${i}`, { tags: { slice: "e" } }); if (r.explored) explored++; }
  assert.ok(explored > 50 && explored < 110, `explored ${explored}/400`);
  let never = 0;
  for (let i = 0; i < 100; i++) if ((await gw.run("best", `y${i}`, { tags: { slice: "e" }, explore: false })).explored) never++;
  assert.equal(never, 0);
  learn.detach();
  await gw.close();
});

test("digest explains routing changes", async () => {
  const { gw, learn } = await setup();
  for (let i = 0; i < 5; i++) learn.feedback((await gw.run("best", `d${i}`)).requestId, -2);
  const dir = mkdtempSync(join(tmpdir(), "cligw-digest-"));
  process.env.CLI_BATON_DIGEST_DIR = dir;
  const out = learn.digest({ force: true });
  const file = typeof out === "string" ? out : out?.path ?? out?.file;
  const text = readFileSync(file, "utf8");
  assert.match(text, /# Routing digest/);
  assert.match(text, /best/);
  learn.detach();
  await gw.close();
});
