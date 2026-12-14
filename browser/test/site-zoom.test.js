const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { SavedZoom, savedZoomAt } = require("../dist/session/site-zoom.js");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "site-zoom-"));
}

test("sites without saved zoom follow the default when it changes", () => {
  let defaultZoom = 1.5;
  const zoom = new SavedZoom(null).siteZoom(() => defaultZoom);
  zoom.setZoom("example.com", 1.25);
  defaultZoom = 1.1;
  assert.equal(zoom.zoomFor("example.com"), 1.25);
  assert.equal(zoom.zoomFor("example.org"), 1.1);
});

test("reset forgets the site's zoom", () => {
  const zoom = new SavedZoom(null).siteZoom(() => 1.5);
  zoom.setZoom("example.com", 2);
  zoom.setZoom("example.com", null);
  assert.equal(zoom.zoomFor("example.com"), 1.5);
});

test("saved zoom survives a restart", () => {
  const dir = tempDir();
  const file = path.join(dir, "site-zoom.json");
  const first = new SavedZoom(file);
  first.set("example.com", 1.75);
  first.set("localhost", 0.8);
  first.set("localhost", null);
  first.flush();
  const second = new SavedZoom(file);
  assert.equal(second.get("example.com"), 1.75);
  assert.equal(second.get("localhost"), undefined);
});

test("a damaged file starts empty and bad entries are skipped", () => {
  const dir = tempDir();
  const file = path.join(dir, "site-zoom.json");
  fs.writeFileSync(file, "{not json");
  assert.equal(new SavedZoom(file).get("example.com"), undefined);
  fs.writeFileSync(file, JSON.stringify({ "example.com": 1.5, "a.com": "2", "b.com": -1, "c.com": null }));
  const zoom = new SavedZoom(file);
  assert.equal(zoom.get("example.com"), 1.5);
  assert.equal(zoom.get("a.com"), undefined);
  assert.equal(zoom.get("b.com"), undefined);
  assert.equal(zoom.get("c.com"), undefined);
});

test("browsers on one profile share its saved zoom", () => {
  const dir = tempDir();
  assert.equal(savedZoomAt(dir), savedZoomAt(dir));
  assert.notEqual(savedZoomAt(null), savedZoomAt(null));
});

test("a change to a site's zoom is reported, and a change to the same value is not", () => {
  const zoom = new SavedZoom(null);
  const changed = [];
  const stop = zoom.onChange((site) => changed.push(site));
  zoom.set("example.com", 1.5);
  zoom.set("example.com", 1.5);
  zoom.set("example.org", null);
  zoom.set("example.com", null);
  stop();
  zoom.set("localhost", 2);
  assert.deepEqual(changed, ["example.com", "example.com"]);
});
