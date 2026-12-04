const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

// scale.js imports electron for display scale lookups, which only exist inside the Electron runtime.
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? {} : load.call(this, request, ...rest);
};

const { CellZoomFollower } = require("../dist/scale.js");

function pane(width, height, cellWidth, cellHeight, basePx) {
  return { width, height, cellWidth, cellHeight, basePx };
}

test("a pane's first real size after a placeholder size is not a font zoom", () => {
  const follower = new CellZoomFollower();
  follower.ratio(pane(640, 384, 8, 16, 12.1));
  assert.equal(follower.ratio(pane(2622, 1776, 19, 37, 28.0)), null);
  assert.equal(follower.ratio(pane(560, 574, 7, 14, 10.6)), null);
});

test("a font zoom in a pane that keeps its size is followed", () => {
  const follower = new CellZoomFollower();
  follower.ratio(pane(560, 574, 7, 14, 10.6));
  assert.ok(Math.abs(follower.ratio(pane(560, 585, 8, 15, 11.4)) - 11.4 / 10.6) < 1e-9);

  const retina = new CellZoomFollower();
  retina.ratio(pane(2622, 1776, 19, 37, 28.0));
  assert.ok(Math.abs(retina.ratio(pane(2620, 1748, 20, 38, 28.8)) - 28.8 / 28.0) < 1e-9);
});

test("font zoom steps that keep the row count are still followed", () => {
  const follower = new CellZoomFollower();
  follower.ratio(pane(552, 564, 24, 47, 35.6));
  assert.ok(Math.abs(follower.ratio(pane(550, 576, 25, 48, 36.4)) - 36.4 / 35.6) < 1e-9);
});

test("moving to a display with another scale is not a font zoom", () => {
  const follower = new CellZoomFollower();
  follower.ratio(pane(1311, 888, 10, 19, 14.4));
  assert.equal(follower.ratio(pane(2622, 1776, 19, 37, 28.0)), null);
});
