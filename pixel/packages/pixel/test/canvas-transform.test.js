const assert = require("node:assert/strict");
const { test } = require("node:test");
const { CanvasTransform } = require("../dist/core.js");

test("an absolute style and pointer coordinates share the same zoom anchor", () => {
  const camera = new CanvasTransform();
  const rect = { x: 10, y: 20, width: 30, height: 40 };
  camera.place(rect, { x: 5, y: 7 }, 2);
  const anchor = { x: 25, y: 37 };
  const point = camera.toWorld(anchor);
  assert.deepEqual(point, { x: 20, y: 35 });
  camera.zoomTo(anchor, 4);
  assert.deepEqual(camera.toCanvas(point), anchor);
  assert.deepEqual(camera.style(rect), {
    position: "absolute",
    inset: { left: -15, top: -23 },
    width: 120,
    height: 160,
  });
});

test("invalid zoom requests leave the mapping intact", () => {
  const camera = new CanvasTransform();
  const point = { x: -0.5, y: 12 };
  for (const scale of [0, -1, Infinity, NaN]) camera.zoomTo(point, scale);
  assert.deepEqual(camera.toWorld(point), point);
});
