const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./fake-electron.js");
const { installTabs } = require("../dist/extensions/engine/api/tabs.js");
const { PageHost } = require("../dist/web/host.js");
const { memorySiteZoom } = require("../dist/web/zoom.js");

function setup({ urls, pageZoom = 1, defaultZoom = 1 }) {
  const siteZoom = memorySiteZoom(defaultZoom);
  const tabs = urls.map((url, index) => {
    const contents = {
      url,
      factor: defaultZoom * pageZoom,
      getURL: () => contents.url,
      getZoomFactor: () => contents.factor,
      setZoomFactor: (factor) => (contents.factor = factor),
      isDestroyed: () => false,
    };
    const host = Object.assign(Object.create(PageHost.prototype), {
      window: { webContents: contents },
      siteZoom,
      pageZoom,
      popups: new Set(),
      state: { url, loading: false, zoom: defaultZoom },
      stopped: false,
    });
    const navigate = (next) => {
      contents.url = next;
      host.applyZoom(next);
    };
    return { id: index + 1, host, contents, navigate };
  });
  const handlers = new Map();
  const window = { active: tabs[0] };
  installTabs({
    router: { handle: (name, handler) => handlers.set(name, handler) },
    tabRef: (id) => (tabs[id - 1] ? { window, tab: tabs[id - 1] } : null),
    currentWindow: () => window,
    contentsOf: (tab) => tab.contents,
    allTabs: () => tabs.map((tab) => ({ window, tab })),
  });
  return { tabs, call: (name, ...args) => handlers.get(`tabs.${name}`)({}, ...args) };
}

test("a zoom set by an extension stays when the tab moves to another page on the site", () => {
  const { tabs, call } = setup({ urls: ["https://example.com/a"] });
  call("setZoom", 1, 1.5);
  tabs[0].navigate("https://example.com/b");
  assert.equal(tabs[0].contents.factor, 1.5);
  tabs[0].navigate("https://example.org/");
  assert.equal(tabs[0].contents.factor, 1);
});

test("extensions read and set zoom without the display correction", () => {
  const { tabs, call } = setup({ urls: ["https://example.com/"], pageZoom: 2 });
  assert.equal(call("getZoom"), 1);
  call("setZoom", 1.5);
  assert.equal(call("getZoom"), 1.5);
  assert.equal(tabs[0].contents.factor, 3);
});

test("a zoom set by an extension reaches the other tabs on the site", () => {
  const { tabs, call } = setup({ urls: ["https://example.com/a", "https://example.com/b", "https://example.org/"] });
  call("setZoom", 1, 1.5);
  assert.deepEqual(tabs.map((tab) => tab.contents.factor), [1.5, 1.5, 1]);
});

test("zoom 0 from an extension goes back to the default zoom", () => {
  const { tabs, call } = setup({ urls: ["https://example.com/"], defaultZoom: 1.25 });
  assert.equal(call("getZoomSettings").defaultZoomFactor, 1.25);
  call("setZoom", 1, 2);
  call("setZoom", 1, 0);
  assert.equal(call("getZoom", 1), 1.25);
  assert.equal(tabs[0].contents.factor, 1.25);
});
