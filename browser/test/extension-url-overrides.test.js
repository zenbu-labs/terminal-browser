const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./fake-electron.js");
const { extensionWindowOpenUrl } = require("../dist/extensions/window-open.js");
const { addressBarUrl } = require("../dist/pages/navigation.js");
const { normalizeUrl } = require("../dist/url.js");

const ID = "a".repeat(32);
const search = (query) => `https://search.example/?q=${query}`;

test("typed chrome:// pages open the terminal-browser:// page of the same name", () => {
  assert.equal(normalizeUrl("chrome://extensions", undefined, search), "terminal-browser://extensions");
  assert.equal(normalizeUrl("chrome://extensions/shortcuts", undefined, search), "terminal-browser://extensions/shortcuts");
  assert.equal(normalizeUrl("chrome://newtab", undefined, search), "terminal-browser://newtab");
  assert.equal(normalizeUrl("chrome://gpu", undefined, search), "chrome://gpu");
});

test("the address bar is empty on a new tab page, also one an extension replaced", () => {
  assert.equal(addressBarUrl("terminal-browser://newtab/", null), "");
  assert.equal(addressBarUrl("chrome-extension://b/b.html", "chrome://newtab/"), "");
  assert.equal(addressBarUrl("https://example.com/", null), "https://example.com/");
});

test("window.open from an extension page opens web and extension pages only", () => {
  assert.equal(extensionWindowOpenUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(extensionWindowOpenUrl(`chrome-extension://${ID}/page.html`), `chrome-extension://${ID}/page.html`);
  for (const refused of ["terminal-browser://extensions", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "chrome://settings", "mailto:a@b.c"]) {
    assert.equal(extensionWindowOpenUrl(refused), null, refused);
  }
});
