// D-280: a number that was in use a moment ago, by a process that ends while its start time is being looked up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { pidAlive } from "../src/supervise.js";

test("a process that ends while its start time is looked up isn't taken for the relay still running", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  try {
    await once(child, "spawn");
    const ended = once(child, "exit");
    // Still there and its start can't be read: yes, as before (refusing is safer than two relays at once).
    assert.equal(pidAlive(child.pid, Date.now(), () => null), true);
    child.kill("SIGKILL"); await ended;
    // Seen alive at first, gone by the time the answer comes: the lookup finds nothing, and neither does a second look.
    const kill = process.kill;
    let looks = 0;
    process.kill = (pid, sig) => (pid === child.pid && sig === 0 && looks++ === 0 ? true : kill.call(process, pid, sig));
    try { assert.equal(pidAlive(child.pid, Date.now(), () => null), false); } finally { process.kill = kill; }
    assert.equal(looks, 2);
  } finally { child.kill("SIGKILL"); }
});
