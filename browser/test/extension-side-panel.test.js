const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.XDG_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tb-side-panel-"));
require("./fake-electron.js");
const { LoadedExtension } = require("../dist/extensions/loaded.js");
const { SidePanelStore } = require("../dist/extensions/side-panel.js");
const { extensionWindowOpenUrl } = require("../dist/extensions/window-open.js");

const ID = "a".repeat(32);

function setup() {
  const record = { id: ID, path: fs.mkdtempSync(path.join(os.tmpdir(), "tb-panel-ext-")), source: "unpacked", grantedPermissions: [], grantedOrigins: [] };
  const extension = new LoadedExtension(record, {
    manifest_version: 3,
    name: "Dock",
    version: "1",
    permissions: ["sidePanel"],
    side_panel: { default_path: "panel.html" },
  });
  const tabs = { active: { contentsId: 1 } };
  const changes = [];
  const window = { id: 7, host: { tabs, sidePanelsChanged: (focus) => changes.push(focus) } };
  const events = [];
  const service = {
    onUnload: () => {},
    get: (id) => (id === ID ? extension : null),
    allWindows: () => [window],
    dispatch: (id, event, args) => events.push([event, args[0]]),
    registerSurface: () => {},
  };
  const store = new SidePanelStore(service);
  const showing = () => {
    const view = store.view(window);
    return view.panels.find((panel) => panel.key === view.showing)?.url ?? null;
  };
  const switchTo = (contentsId) => {
    tabs.active = { contentsId };
    store.tabActivated(window);
  };
  return { extension, window, store, showing, switchTo, changes, events };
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
  const { extension, window, store, showing, switchTo, changes } = setup();
  store.toggle(window, extension);
  assert.equal(showing(), `chrome-extension://${ID}/panel.html`);
  assert.equal(changes.at(-1), true);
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
  const { extension, window, store, events } = setup();
  store.toggle(window, extension);
  assert.deepEqual(events, []);
  const contents = { id: 40, isLoading: () => false, getURL: () => `chrome-extension://${ID}/panel.html`, once: () => {} };
  store.mounted(window, `${ID}:global`, contents);
  assert.deepEqual(events, [["sidePanel.onOpened", { path: "/panel.html", windowId: 7 }]]);
  store.closeSelf(contents);
  assert.deepEqual(events.at(-1), ["sidePanel.onClosed", { path: "/panel.html", windowId: 7 }]);
});

test("removing a tab drops its tab-specific options and panel", () => {
  const { extension, window, store, showing, switchTo } = setup();
  switchTo(2);
  store.setOptions(extension, 2, { path: "tab.html" });
  store.openForTab(window, extension, 2);
  store.tabRemoved(window, 2);
  assert.deepEqual(store.getOptions(extension, 2), { enabled: true, path: "panel.html" });
  assert.equal(store.view(window).panels.some((panel) => panel.url.endsWith("tab.html")), false);
  switchTo(1);
  assert.equal(showing(), `chrome-extension://${ID}/panel.html`);
});

test("window.open from an extension page opens web and extension pages only", () => {
  assert.equal(extensionWindowOpenUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(extensionWindowOpenUrl(`chrome-extension://${ID}/page.html`), `chrome-extension://${ID}/page.html`);
  for (const refused of ["terminal-browser://extensions", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "chrome://settings", "mailto:a@b.c"]) {
    assert.equal(extensionWindowOpenUrl(refused), null, refused);
  }
});
