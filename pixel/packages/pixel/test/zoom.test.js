const assert = require("node:assert/strict");
const { test } = require("node:test");

const { clampZoom, memorySiteZoom, nextZoom, zoomSite } = require("../dist/web/zoom.js");

test("ports on one hostname share a remembered zoom", () => {
  assert.equal(zoomSite("http://localhost:3000/a"), zoomSite("http://localhost:3001/b"));
  assert.equal(zoomSite("https://example.com./"), zoomSite("https://example.com/path"));
});

test("urls without a hostname are remembered one by one", () => {
  assert.notEqual(zoomSite("file:///tmp/a.html"), zoomSite("file:///tmp/b.html"));
  assert.notEqual(zoomSite("http://localhost/"), zoomSite("http://example.com/"));
});

test("zoom steps through presets and stops at the ends", () => {
  assert.equal(nextZoom(1, 1), 1.1);
  assert.equal(nextZoom(1, -1), 0.9);
  assert.equal(nextZoom(1.2, 1), 1.25);
  assert.equal(nextZoom(5, 1), 5);
  assert.equal(nextZoom(0.25, -1), 0.25);
});

test("a factor with the display correction stays in the zoom range", () => {
  assert.equal(clampZoom(1.5 * 2), 3);
  assert.equal(clampZoom(4 * 2), 5);
  assert.equal(clampZoom(0.25 * 0.5), 0.25);
});

test("sites zoom on their own and go back to the default on reset", () => {
  const zoom = memorySiteZoom(1.25);
  zoom.setZoom("example.com", 2);
  assert.equal(zoom.zoomFor("example.com"), 2);
  assert.equal(zoom.zoomFor("example.org"), 1.25);
  zoom.setZoom("example.com", null);
  assert.equal(zoom.zoomFor("example.com"), 1.25);
});
