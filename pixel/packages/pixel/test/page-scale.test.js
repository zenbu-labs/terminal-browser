const assert = require("node:assert/strict");
const { test } = require("node:test");

const { installedBinding, setBinding } = require("../dist/react/binding.js");
const { PageScaler, hostDisplayScale, knownDisplayScale, electronDisplays, displayHz } = require("../dist/scale.js");

function pane(width, height, cellWidth, cellHeight, basePx) {
  return { width, height, cellWidth, cellHeight, basePx };
}

const LAPTOP = { x: 0, y: 0, width: 1512, height: 982, scaleFactor: 2 };
const MONITOR = { x: 1512, y: 0, width: 2560, height: 1440, scaleFactor: 1 };

function desk(monitors, cursor) {
  const at = (point) =>
    monitors.find((m) => point.x >= m.x && point.x < m.x + m.width && point.y >= m.y && point.y < m.y + m.height) ??
    monitors[0];
  return {
    scaleFactors: () => monitors.map((m) => m.scaleFactor),
    cursorScale: () => at(cursor).scaleFactor,
    scaleAt: (bounds) => at({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }).scaleFactor,
  };
}

function near(actual, expected) {
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
}

test("a pane's first real size after a placeholder size is not a font zoom", () => {
  const scaler = new PageScaler(desk([LAPTOP], { x: 10, y: 10 }), 2);
  scaler.resized(pane(640, 384, 8, 16, 12.1));
  assert.equal(scaler.resized(pane(2622, 1776, 19, 37, 28.0)), null);
  assert.equal(scaler.resized(pane(560, 574, 7, 14, 10.6)), null);
});

test("a font zoom in a pane that keeps its size is followed", () => {
  const scaler = new PageScaler(desk([LAPTOP], { x: 10, y: 10 }), 2);
  scaler.resized(pane(560, 574, 7, 14, 10.6));
  near(scaler.resized(pane(560, 585, 8, 15, 11.4)), 11.4 / 10.6);

  const retina = new PageScaler(desk([LAPTOP], { x: 10, y: 10 }), 2);
  retina.resized(pane(2622, 1776, 19, 37, 28.0));
  near(retina.resized(pane(2620, 1748, 20, 38, 28.8)), 28.8 / 28.0);
});

test("font zoom steps that keep the row count are still followed", () => {
  const scaler = new PageScaler(desk([LAPTOP], { x: 10, y: 10 }), 2);
  scaler.resized(pane(552, 564, 24, 47, 35.6));
  near(scaler.resized(pane(550, 576, 25, 48, 36.4)), 36.4 / 35.6);
});

test("a terminal on the 1x monitor launched while the cursor is on the 2x laptop renders pages at 1x", () => {
  const displays = desk([LAPTOP, MONITOR], { x: 100, y: 100 });
  const scaler = new PageScaler(displays, hostDisplayScale(null, {}, displays));
  near(scaler.located({ x: 1700, y: 200, width: 1200, height: 800 }), 0.5);
  near(scaler.pageZoom, 0.5);
});

test("finding the terminal on the display that was already assumed changes nothing", () => {
  const displays = desk([LAPTOP, MONITOR], { x: 2000, y: 100 });
  const scaler = new PageScaler(displays, hostDisplayScale(null, {}, displays));
  assert.equal(scaler.located({ x: 1700, y: 200, width: 1200, height: 800 }), null);
  near(scaler.pageZoom, 1);
});

test("dragging the terminal from the 1x monitor to the 2x laptop and back keeps pages the same size", () => {
  const scaler = new PageScaler(desk([LAPTOP, MONITOR], { x: 2000, y: 100 }), 1);
  scaler.resized(pane(1311, 888, 10, 19, 14.4));

  near(scaler.resized(pane(2622, 1776, 19, 37, 28.0)), 2);
  near(scaler.pageZoom, 2);

  near(scaler.resized(pane(1311, 888, 10, 19, 14.4)), 0.5);
  near(scaler.pageZoom, 1);
});

test("a pane that doubles in size on a desk where every display has the same scale is a resize, not a display move", () => {
  const scaler = new PageScaler(desk([LAPTOP, { ...MONITOR, scaleFactor: 2 }], { x: 10, y: 10 }), 2);
  scaler.resized(pane(1311, 888, 10, 19, 14.4));
  assert.equal(scaler.resized(pane(2622, 1776, 19, 37, 28.0)), null);
  near(scaler.pageZoom, 1);
});

test("a pane that grows wider and taller by different amounts is a resize, not a display move", () => {
  const scaler = new PageScaler(desk([LAPTOP, MONITOR], { x: 2000, y: 100 }), 1);
  scaler.resized(pane(1311, 888, 10, 19, 14.4));
  assert.equal(scaler.resized(pane(2622, 1200, 19, 37, 28.0)), null);
  near(scaler.pageZoom, 1);
});

test("standalone WebViews follow the cursor and the display containing most of the terminal", t => {
  const previous = installedBinding();
  t.after(() => setBinding(previous));
  setBinding({
    activeDisplays: () => [LAPTOP, MONITOR].map(m => ({ ...m, scale: m.scaleFactor, hz: 120 })),
    cursorPosition: () => [1600, 100],
  });
  assert.equal(displayHz(), 120);
  assert.deepEqual(electronDisplays.scaleFactors(), [2, 1]);
  assert.equal(electronDisplays.cursorScale(), 1);
  assert.equal(electronDisplays.scaleAt({ x: 1400, y: 0, width: 800, height: 600 }), 1);
  assert.equal(electronDisplays.scaleAt({ x: 800, y: 0, width: 800, height: 600 }), 2);
});

test("a page asked for in CSS pixels gets exactly that size at every display scale", () => {
  const { cssSize, deviceSize } = require("../dist/web/types.js");
  for (const scale of [1, 1.1, 1.25, 4 / 3, 1.5, 1.75, 1.7999999523162842, 2, 2.25, 3]) {
    for (let side = 200; side <= 8192; side++) {
      const device = deviceSize(side, side, scale);
      assert.deepEqual(cssSize(device.width, device.height, scale), { width: side, height: side });
    }
  }
});

test("Linux display rates use the current mode, preferring the primary X11 output", () => {
  const { x11Hz, waylandHz } = require("../dist/linux-display.js");
  const outputs = "HDMI-1 connected 1280x720\n  1280x720 60.00*+\nDP-1 connected primary 2560x1440\n  2560x1440 165.00 + 143.97*";
  assert.equal(x11Hz(outputs), 143.97);
  assert.equal(x11Hz(outputs.replace(" primary", "")), 60);
  const modes = [
    "mode:",
    "  width: 1920 px, height: 1080 px, refresh: 60.000 Hz,",
    "  flags: preferred",
    "mode:",
    "  width: 1920 px, height: 1080 px, refresh: 119.980 Hz,",
    "  flags: current",
  ];
  assert.equal(waylandHz(modes.join("\n")), 119.98);
  assert.equal(x11Hz(""), undefined);
  assert.equal(waylandHz(""), undefined);
});

test("text follows the display's own scale when the terminal is on this machine", () => {
  assert.equal(knownDisplayScale(null, {}, desk([LAPTOP], { x: 10, y: 10 })), 2);
  assert.equal(knownDisplayScale(null, {}, desk([LAPTOP, MONITOR], { x: 2000, y: 100 })), 1);
  assert.equal(knownDisplayScale({ reportsCssPixels: true }, {}, desk([LAPTOP], { x: 10, y: 10 })), 1);
});

test("the display's scale is unknown over ssh and without displays, unless it is set", () => {
  const displays = desk([LAPTOP], { x: 10, y: 10 });
  assert.equal(knownDisplayScale(null, { SSH_CONNECTION: "a 1 b 2" }, displays), null);
  assert.equal(knownDisplayScale(null, {}, { ...displays, scaleFactors: () => [] }), null);
  assert.equal(knownDisplayScale(null, { SSH_CONNECTION: "a 1 b 2", PIXEL_DISPLAY_SCALE: "2" }, displays), 2);
});
