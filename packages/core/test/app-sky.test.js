// D-330: the words the app draws over its sky can be read at every hour of the day. The sky's
// colours are checked against white text every five minutes over 24 hours, over the whole band the
// words may use: a contrast of at least 4.5:1 (WCAG AA), noon and the hours of dawn and dusk included.
import { test } from "node:test";
import assert from "node:assert/strict";
import { skyAt, colourAt, contrast, TEXT_BAND, daylight, bodies, mix, luminance } from "../src/app-sky.js";

test("contrast and mixing follow WCAG's own numbers", () => {
  assert.equal(Math.round(contrast("#ffffff", "#000000")), 21);
  assert.equal(contrast("#777777", "#777777"), 1);
  assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
  assert.ok(Math.abs(luminance("#ffffff") - 1) < 1e-9);
});

test("white words over the sky's top band are readable at every hour, noon included", () => {
  let worst = { ratio: 99 };
  for (let m = 0; m < 24 * 60; m += 5) {
    const stops = skyAt(m / 60);
    for (let y = 0; y <= TEXT_BAND + 1e-9; y += 0.02) {
      const ratio = contrast("#ffffff", colourAt(stops, y));
      if (ratio < worst.ratio) worst = { ratio, hour: m / 60, y };
    }
  }
  assert.ok(worst.ratio >= 4.5, `lowest contrast ${worst.ratio.toFixed(2)} at ${worst.hour.toFixed(2)}h, height ${worst.y.toFixed(2)}`);
});

test("the sky turns with the clock: dark at night, light at the horizon by day, and it wraps at midnight", () => {
  assert.ok(luminance(skyAt(2)[2]) < 0.1, "night horizon");
  assert.ok(luminance(skyAt(12)[2]) > 0.5, "noon horizon");
  assert.deepEqual(skyAt(0), skyAt(24));
  assert.deepEqual(skyAt(-1), skyAt(23));
  assert.equal(daylight(2), 0);
  assert.equal(daylight(12), 1);
  assert.ok(daylight(6.5) > 0 && daylight(6.5) < 1);
});

test("the sun has the day and the moon the night", () => {
  assert.equal(bodies(13).sun.shown, true);
  assert.equal(bodies(13).moon.shown, false);
  assert.equal(bodies(1).moon.shown, true);
  assert.equal(bodies(1).sun.shown, false);
  assert.ok(bodies(13).sun.up > 0.9, "high at midday");
});
