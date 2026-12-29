// D-331: the icon by the clock asks the dashboard for one small thing: the mood, the sentence and
// how many things need you, from the same words the app shows (app-view.js). With the token only,
// and without a live usage read, so asking every 45 seconds costs next to nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveDashboard } from "../src/dashboard.js";
import { pause } from "../src/pause.js";

const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const TOKEN = "tray-token-0123456789abcdef";

test("/tray.json: the mood and the sentence, with the token only, and no live usage read", async () => {
  const shared = tmp("tray-shared-");
  const gw = { env: { HOME: tmp("tray-home-") }, stateDir: null, sharedDir: shared, status: () => ({ targets: [] }), sessionStore: { list: () => [] }, redact: (s) => s, config: { targets: {} } };
  const s = await serveDashboard({ gateway: gw, token: TOKEN, port: 0, cwds: () => [] });
  try {
    assert.equal((await fetch(s.url + "/tray.json")).status, 401);
    const first = await (await fetch(s.url + "/tray.json", { headers: { authorization: `Bearer ${TOKEN}` } })).json();
    assert.equal(first.mood, "first");
    assert.match(first.headline, /^Nothing has happened yet/);
    assert.equal(first.needs, 0);
    pause(shared);
    const paused = await (await fetch(s.url + "/tray.json", { headers: { authorization: `Bearer ${TOKEN}` } })).json();
    assert.equal(paused.mood, "paused");
    assert.equal(paused.paused, true);
    assert.deepEqual(Object.keys(paused).sort(), ["headline", "mood", "needs", "paused"], "nothing else: no goal list, no folders");
  } finally { await s.close(); }
});
