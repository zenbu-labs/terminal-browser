const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./fake-electron.js");
const { addressBarUrl, overriddenNewTab, urlOverride } = require("../dist/pages/navigation.js");
const { normalizeUrl } = require("../dist/url.js");

const search = (query) => `https://search.example/?q=${query}`;

function extension(id, newtab) {
  return { id, manifest: { chrome_url_overrides: newtab ? { newtab } : undefined }, url: (file) => `chrome-extension://${id}/${file}` };
}

test("typed chrome:// pages open the terminal-browser:// page of the same name", () => {
  assert.equal(normalizeUrl("chrome://extensions", undefined, search), "terminal-browser://extensions");
  assert.equal(normalizeUrl("chrome://extensions/shortcuts", undefined, search), "terminal-browser://extensions/shortcuts");
  assert.equal(normalizeUrl("chrome://newtab", undefined, search), "terminal-browser://newtab");
  assert.equal(normalizeUrl("chrome://gpu", undefined, search), "chrome://gpu");
});

test("the most recently loaded extension that replaces the new tab page wins", () => {
  const service = { loaded: new Map([["a", extension("a", "a.html")], ["b", extension("b", "b.html")], ["c", extension("c")]]) };
  assert.equal(urlOverride(service, "newtab"), "chrome-extension://b/b.html");
  assert.equal(overriddenNewTab(service), "terminal-browser://newtab/");
  assert.equal(overriddenNewTab({ loaded: new Map([["c", extension("c")]]) }), null);
});

test("the address bar is empty on a new tab page, also one an extension replaced", () => {
  assert.equal(addressBarUrl("terminal-browser://newtab/", null), "");
  assert.equal(addressBarUrl("chrome-extension://b/b.html", "chrome://newtab/"), "");
  assert.equal(addressBarUrl("https://example.com/", null), "https://example.com/");
});
