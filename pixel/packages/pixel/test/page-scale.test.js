const assert = require("node:assert/strict");
const { test } = require("node:test");

const { installedBinding, setBinding } = require("../dist/react/binding.js");
const { PageScaler, displayHz } = require("../dist/scale.js");

function pane(width, height, cellWidth, cellHeight, displayScale) {
  return { width, height, cellWidth, cellHeight, displayScale };
}

function near(actual, expected) {
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
}

test("a pane's first real size after a placeholder size is not a font zoom", () => {
  const scaler = new PageScaler(2);
  scaler.resized(pane(640, 384, 8, 16, 2));
  assert.equal(scaler.resized(pane(2622, 1776, 19, 37, 2)), null);
  assert.equal(scaler.resized(pane(560, 574, 7, 14, 2)), null);
});

test("a font zoom in a pane that keeps its size is followed", () => {
  const scaler = new PageScaler(2);
  scaler.resized(pane(560, 574, 7, 14, 2));
  near(scaler.resized(pane(560, 585, 8, 15, 2)), 15 / 14);

  const retina = new PageScaler(2);
  retina.resized(pane(2622, 1776, 19, 37, 2));
  near(retina.resized(pane(2620, 1748, 20, 38, 2)), 38 / 37);
});

test("font zoom steps that keep the row count are still followed", () => {
  const scaler = new PageScaler(2);
  scaler.resized(pane(552, 564, 24, 47, 2));
  near(scaler.resized(pane(550, 576, 25, 48, 2)), 48 / 47);
});

test("a font zoom step that keeps the cells as wide is followed", () => {
  const scaler = new PageScaler(1);
  scaler.resized(pane(800, 465, 8, 15, 1));
  near(scaler.resized(pane(800, 464, 8, 16, 1)), 16 / 15);
});

test("dragging the terminal from the 1x monitor to the 2x laptop and back keeps pages the same size", () => {
  const scaler = new PageScaler(1);
  scaler.resized(pane(1311, 888, 10, 19, 1));

  near(scaler.resized(pane(2622, 1776, 19, 37, 2)), 2);
  near(scaler.pageZoom, 2);

  near(scaler.resized(pane(1311, 888, 10, 19, 1)), 0.5);
  near(scaler.pageZoom, 1);
});

test("a pane that doubles in size while its display stays the same is a resize", () => {
  const scaler = new PageScaler(2);
  scaler.resized(pane(1311, 888, 10, 19, 2));
  assert.equal(scaler.resized(pane(2622, 1776, 19, 37, 2)), null);
  near(scaler.pageZoom, 1);
});

test("pages made for another scale are zoomed to the terminal's display", () => {
  near(new PageScaler(1, 2).pageZoom, 2);
});

test("native displays provide the refresh rate without Electron", { skip: process.platform === "linux" }, (t) => {
  const binding = installedBinding();
  t.after(() => setBinding(binding));
  setBinding({ activeDisplays: () => [{ x: 0, y: 0, width: 1512, height: 982, scale: 2, hz: 120 }] });
  assert.equal(displayHz(), 120);
});
