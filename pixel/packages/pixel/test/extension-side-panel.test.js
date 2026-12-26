const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

require("./fake-electron.js");
const { LoadedExtension } = require("../dist/extensions/engine/loaded.js");
const { SidePanelStore } = require("../dist/extensions/engine/side-panel.js");

const ID = "a".repeat(32);

function setup() {
  const record = { id: ID, path: fs.mkdtempSync(path.join(os.tmpdir(), "pixel-panel-ext-")), source: "unpacked", grantedPermissions: [], grantedOrigins: [] };
  const extension = new LoadedExtension(record, {
    manifest_version: 3,
    name: "Dock",
    version: "1",
    permissions: ["sidePanel"],
    side_panel: { default_path: "panel.html" },
  });
  const tabs = new Map([1, 2].map((contentsId) => [contentsId, { id: `tab-${contentsId}`, contentsId }]));
  const window = { id: 7, key: "main", active: tabs.get(1), byContentsId: (id) => tabs.get(id) ?? null };
  const events = [];
  const calls = [];
  let shown = null;
  const service = {
    onUnload: () => {},
    get: (id) => (id === ID ? extension : null),
    allWindows: () => [window],
    dispatch: (id, event, args) => events.push([event, args[0]]),
    changed: () => {},
    pageFor: (_window, _extension, kind, url, tab, key) => ({ key, kind, url, tabId: tab?.id ?? null }),
    addSurface: () => {},
    forgetSurface: () => {},
    app: {
      openSidePanel(page, focus) {
        shown = page;
        calls.push(["open", page.url, focus]);
      },
      closeSidePanel(page) {
        if (shown?.key === page.key) shown = null;
        calls.push(["close", page.url]);
      },
      disposeSidePanel: (key) => calls.push(["dispose", key]),
      error: (_id, message) => assert.fail(message),
    },
  };
  const store = new SidePanelStore(service);
  const showing = () => shown?.url ?? null;
  const switchTo = (contentsId) => {
    window.active = tabs.get(contentsId);
    store.tabActivated(window);
  };
  return { extension, window, store, showing, switchTo, calls, events, page: () => shown };
}

test("options come from the manifest until the extension sets them, and a tab's options apply only to that tab", () => {
  const { extension, store } = setup();
  assert.deepEqual(store.getOptions(extension, null), { enabled: true, path: "panel.html" });
  store.setOptions(extension, 2, { path: "tab.html" });
  assert.deepEqual(store.getOptions(extension, 2), { enabled: true, path: "tab.html", tabId: 2 });
  assert.deepEqual(store.getOptions(extension, 1), { enabled: true, path: "panel.html" });
  store.setOptions(extension, null, { enabled: false });
  assert.equal(store.hasPanelForTab(extension, 1), false);
  assert.equal(store.hasPanelForTab(extension, 2), true);
});

test("the global panel follows tab switches, a tab-specific panel shows only on its tab, and toggling closes it", () => {
  const { extension, window, store, showing, switchTo, calls } = setup();
  store.toggle(window, extension);
  assert.equal(showing(), `chrome-extension://${ID}/panel.html`);
  assert.deepEqual(calls.at(-1), ["open", `chrome-extension://${ID}/panel.html`, true]);
  switchTo(2);
  assert.equal(showing(), `chrome-extension://${ID}/panel.html`);

  store.setOptions(extension, 2, { path: "tab.html" });
  store.openForTab(window, extension, 2);
  assert.equal(showing(), `chrome-extension://${ID}/tab.html`);
  switchTo(1);
  assert.equal(showing(), `chrome-extension://${ID}/panel.html`);
  switchTo(2);
  assert.equal(showing(), `chrome-extension://${ID}/tab.html`);

  store.toggle(window, extension);
  assert.equal(showing(), null);
  switchTo(1);
  assert.equal(showing(), null);
});

test("onOpened fires once the panel page has loaded, and onClosed when it goes away", () => {
  const { extension, window, store, events, page } = setup();
  store.toggle(window, extension);
  assert.deepEqual(events, []);
  const contents = { id: 40, isLoading: () => false, getURL: () => `chrome-extension://${ID}/panel.html`, once: () => {} };
  store.mounted(window, page().key, contents);
  assert.deepEqual(events, [["sidePanel.onOpened", { path: "/panel.html", windowId: 7 }]]);
  store.closeSelf(contents);
  assert.deepEqual(events.at(-1), ["sidePanel.onClosed", { path: "/panel.html", windowId: 7 }]);
});

test("removing a tab drops its tab-specific options and panel", () => {
  const { extension, window, store, showing, switchTo, calls } = setup();
  switchTo(2);
  store.setOptions(extension, 2, { path: "tab.html" });
  store.openForTab(window, extension, 2);
  assert.equal(showing(), `chrome-extension://${ID}/tab.html`);
  store.tabRemoved(window, 2);
  assert.deepEqual(store.getOptions(extension, 2), { enabled: true, path: "panel.html" });
  assert.equal(calls.some(([call]) => call === "dispose"), true);
});

test("an app that closes the panel itself turns it off, and one that hides an older panel changes nothing", () => {
  const { extension, window, store, showing, page } = setup();
  store.toggle(window, extension);
  store.closedByApp(window, "panel:another");
  assert.equal(showing(), `chrome-extension://${ID}/panel.html`);
  store.closedByApp(window, page().key);
  assert.equal(store.showingExtension(window), null);
});
