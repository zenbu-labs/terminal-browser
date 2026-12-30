const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./fake-electron.js");
const { ActionStore } = require("../dist/extensions/engine/action.js");
const { installTabs } = require("../dist/extensions/engine/api/tabs.js");
const { LoadedExtension } = require("../dist/extensions/engine/loaded.js");

const ID = "a".repeat(32);
const OTHER = "b".repeat(32);
const TAB = 1;

function setup({ hosts = ["<all_urls>"], allowFileAccess = false } = {}) {
  const record = { id: ID, path: "/extension", source: "unpacked", allowFileAccess, grantedPermissions: [], grantedOrigins: [] };
  const extension = new LoadedExtension(record, { manifest_version: 3, name: "Camera", version: "1", action: {}, host_permissions: hosts });
  const handlers = new Map();
  const tab = { id: "tab-1", contentsId: TAB };
  const window = { id: 7, active: tab };
  const page = { url: "", captures: 0 };
  const contents = {
    mainFrame: page,
    capturePage: async () => {
      page.captures++;
      return { toDataURL: () => "data:image/png;base64,AA==" };
    },
  };
  const service = {
    router: { handle: (method, handler) => handlers.set(method, handler) },
    loaded: new Map([[ID, extension]]),
    sidePanels: { availability: () => ({ panel: false, panelTabs: [] }) },
    resolveWindowId: () => window,
    contentsOf: () => contents,
    tabRef: (id) => (id === TAB ? { window, tab } : null),
    changed: () => {},
  };
  const actions = new ActionStore(service);
  actions.extensionLoaded(extension);
  actions.install(service);
  installTabs(service);
  const call = (method, ...args) => handlers.get(method)({ extension }, ...args);
  const capture = (url) => {
    page.url = url;
    return call("tabs.captureVisibleTab", { format: "png" });
  };
  return { actions, call, capture, page, ref: { window, tab } };
}

test("isEnabled reports what the extension set and not whether a content rule matched the page", () => {
  const { actions, call, ref } = setup();
  call("action.disable");
  actions.setDeclarative(ID, TAB, { shown: true, icon: null });
  assert.equal(call("action.isEnabled", TAB), false);
  assert.equal(actions.snapshot([ref])[ID].tabs[0][1].enabled, true);

  call("action.enable", TAB);
  assert.equal(call("action.isEnabled", TAB), true);
  assert.equal(call("action.isEnabled"), false);
  call("action.disable", TAB);
  assert.equal(call("action.isEnabled", TAB), false);
});

test("captureVisibleTab refuses pages the extension can't access", async () => {
  const { capture, page } = setup();
  for (const url of [
    "file:///Users/someone/taxes.pdf",
    `chrome-extension://${OTHER}/vault.html`,
    `blob:chrome-extension://${OTHER}/1234`,
    "blob:null/1234",
    "terminal-browser://extensions/",
    "chrome://settings/",
    "https://chromewebstore.google.com/",
    "data:text/html,secret",
    "",
  ]) {
    await assert.rejects(() => capture(url), /Cannot access|cannot be scripted/, url);
  }
  assert.equal(page.captures, 0);
});

test("captureVisibleTab captures web pages, their blobs, the extension's own pages, and files with file access", async () => {
  const { capture } = setup();
  for (const url of [
    "https://example.com/",
    "http://localhost:3000/",
    "blob:https://example.com/1234",
    `chrome-extension://${ID}/page.html`,
    `blob:chrome-extension://${ID}/1234`,
  ]) {
    assert.match(await capture(url), /^data:image\/png/, url);
  }
  assert.match(await setup({ allowFileAccess: true }).capture("file:///Users/someone/taxes.pdf"), /^data:image\/png/);
});

test("captureVisibleTab still needs access to every site", async () => {
  const { capture, page } = setup({ hosts: ["https://example.com/*"] });
  await assert.rejects(() => capture("https://example.com/"), /<all_urls>/);
  assert.equal(page.captures, 0);
});
