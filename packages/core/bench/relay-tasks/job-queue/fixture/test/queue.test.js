import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueue } from "../src/queue.js";

test("runs a job", async () => {
  const q = createQueue();
  const id = q.add("a", async () => 42);
  await q.tick();
  assert.equal(q.status(id), "done");
  assert.equal(q.result(id), 42);
});
