const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const { test } = require("node:test");

// display-follow.js and scale.js import electron's screen, which only exists inside the Electron runtime.
const screen = Object.assign(new EventEmitter(), {
  displays: [],
  getAllDisplays: () => screen.displays,
});
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? { screen } : load.call(this, request, ...rest);
};

const { followDisplayScale } = require("../dist/display-follow.js");
const { ViewRegistry } = require("../dist/registry.js");
const { CellZoomFollower, displayScalePinned } = require("../dist/scale.js");

const BUILTIN = { id: 1, scaleFactor: 2 };
const EXTERNAL = { id: 2, scaleFactor: 1 };

function setup(displays, scale) {
  screen.removeAllListeners();
  screen.displays = displays;
  const registry = new ViewRegistry({ info: { colors: {} } }, scale, false, { quit() {} });
  const changes = [];
  const follower = followDisplayScale(registry.scale, (next) => changes.push(next));
  return { registry, changes, follower };
}

function emit(event, displays) {
  screen.displays = displays;
  screen.emit(event);
}

test("undocking from a 1x monitor switches to the built-in 2x scale", () => {
  const { registry, changes } = setup([EXTERNAL], 1);
  const seen = [];
  registry.scale.subscribe(() => seen.push(registry.displayScale));
  emit("display-removed", [BUILTIN]);
  assert.equal(registry.displayScale, 2);
  assert.deepEqual(changes, [2]);
  assert.deepEqual(seen, [2]);
});

test("a new mix of scales keeps the current scale", () => {
  const { registry, changes } = setup([BUILTIN], 2);
  emit("display-added", [BUILTIN, EXTERNAL]);
  assert.equal(registry.displayScale, 2);
  assert.deepEqual(changes, []);
});

test("a mix of scales seen before gets its old scale back", () => {
  const { registry, changes } = setup([BUILTIN, EXTERNAL], 1);
  emit("display-removed", [BUILTIN]);
  emit("display-added", [EXTERNAL, BUILTIN]);
  assert.equal(registry.displayScale, 1);
  assert.deepEqual(changes, [2, 1]);
});

test("a scale change on the only display is followed once", () => {
  const { registry, changes } = setup([BUILTIN], 2);
  emit("display-metrics-changed", [EXTERNAL]);
  emit("display-metrics-changed", [EXTERNAL]);
  assert.equal(registry.displayScale, 1);
  assert.deepEqual(changes, [1]);
});

test("check() picks up a change before the display event arrives", () => {
  const { registry, follower } = setup([EXTERNAL], 1);
  screen.displays = [BUILTIN];
  follower.check("resize");
  assert.equal(registry.displayScale, 2);
});

test("stop() removes every display listener", () => {
  const { follower } = setup([BUILTIN], 2);
  follower.stop();
  for (const event of ["display-added", "display-removed", "display-metrics-changed"]) {
    assert.equal(screen.listenerCount(event), 0, event);
  }
});

test("an explicit scale or a terminal that reports CSS pixels pins the scale", () => {
  assert.equal(displayScalePinned(null, { PIXEL_DISPLAY_SCALE: "1.5" }), true);
  assert.equal(displayScalePinned({ reportsCssPixels: true }, {}), true);
  assert.equal(displayScalePinned({ reportsCssPixels: false }, {}), false);
  assert.equal(displayScalePinned(null, { PIXEL_DISPLAY_SCALE: "0" }), false);
  assert.equal(displayScalePinned(null, { PIXEL_DISPLAY_SCALE: "auto" }), false);
});

function pageZoom(...samples) {
  const zoom = new CellZoomFollower();
  let applied = 1;
  for (const [rows, cellHeight, basePx, scale] of samples) {
    const ratio = zoom.ratio({ height: rows * cellHeight, cellHeight, basePx }, scale);
    if (ratio != null) applied *= ratio;
  }
  return applied;
}

const AT_1X = [60, 17, 13, 1];

test("moving to a 2x display in one resize is not read as a font zoom", () => {
  assert.equal(pageZoom(AT_1X, [45, 34, 26, 2]), 1);
});

test("moving to a 1.5x display with rounded cells is not read as a font zoom", () => {
  assert.equal(pageZoom(AT_1X, [50, 26, 20, 1.5]), 1);
});

test("cells reported after the new scale are not read as a font zoom", () => {
  assert.equal(pageZoom(AT_1X, [60, 17, 13, 2], [45, 34, 26, 2]), 1);
  assert.equal(pageZoom(AT_1X, [60, 17, 13, 2], [50, 17, 13, 2], [45, 34, 26, 2]), 1);
});

test("font zoom is followed again once the display change is done", () => {
  assert.equal(pageZoom(AT_1X, [45, 34, 26, 2], [38, 40, 30, 2]), 30 / 26);
  assert.equal(pageZoom(AT_1X, [60, 17, 13, 2], [45, 34, 26, 2], [38, 40, 30, 2]), 30 / 26);
});

test("a terminal font zoom still scales the page", () => {
  assert.equal(pageZoom([60, 34, 26, 2], [51, 40, 30, 2]), 30 / 26);
});
