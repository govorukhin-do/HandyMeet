import assert from "node:assert/strict";
import { test } from "node:test";
import { overlayGrowth, cardOverflow } from "./growOverlay.ts";

const panel = {
  size: { width: 615, height: 660 },
  outerHeight: 668,
  position: { x: 500, y: 100 },
  scale: 1.5,
  workArea: { position: { x: 0, y: 0 }, size: { width: 1920, height: 1040 } },
};
test("card overflow ignores empty, hidden, rounding and independently scrollable transcript", () => {
  assert.equal(cardOverflow(0, 500, false), 0);
  assert.equal(cardOverflow(300, 700, false), 0);
  assert.equal(cardOverflow(300, 301, true), 0);
  assert.equal(cardOverflow(300, 736, true), 436);
});
test("fit in place with physical width, DPI-aware growth and no tiny repeated steps", () => {
  const next = overlayGrowth(panel, 25);
  assert.deepEqual(next, { x: 500, y: 100, width: 615, height: 756 });
  assert.equal(overlayGrowth(panel, 0), null);
  assert.equal(overlayGrowth(panel, -10), null);
});
test("grow up if needed, fit a monitor left and above the primary and keep the taskbar free", () => {
  const left = {
    ...panel,
    position: { x: -900, y: -500 },
    workArea: {
      position: { x: -1920, y: -800 },
      size: { width: 1920, height: 1000 },
    },
  };
  assert.deepEqual(overlayGrowth(left, 100), {
    x: -900,
    y: -618,
    width: 615,
    height: 810,
  });
  assert.deepEqual(overlayGrowth(left, 2500), {
    x: -900,
    y: -800,
    width: 615,
    height: 992,
  });
});
test("never shrink or loop at the work area limit even after DPI or monitor changes", () => {
  const maxed = {
    ...panel,
    size: { width: 615, height: 1032 },
    outerHeight: 1040,
  };
  assert.equal(overlayGrowth(maxed, 700), null);
  assert.equal(overlayGrowth({ ...maxed, outerHeight: 1072 }, 700), null);
  assert.equal(overlayGrowth({ ...panel, scale: 0 }, 200), null);
  assert.equal(overlayGrowth({ ...panel, scale: NaN }, 200), null);
});
test("fractional scaling rounds extra pixels up and leaves monitor borders alone", () => {
  const next = overlayGrowth({ ...panel, scale: 1.25 }, 65);
  assert.deepEqual(next, { x: 500, y: 100, width: 615, height: 742 });
});
