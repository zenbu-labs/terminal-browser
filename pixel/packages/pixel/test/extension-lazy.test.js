const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");

const electron = require("./fake-electron.js");
const { fakeEngine } = require("./extension-kit.js");
const { installApis } = require("../dist/extensions/engine/api/index.js");
const { API_METHODS } = require("../dist/extensions/engine/protocol.js");
const { ExtensionService } = require("../dist/extensions/engine/service.js");

const session = electron.session.defaultSession;
const extensionPreloads = () => session.preloads.filter((script) => script.filePath.endsWith("extension-preload.js"));
const extensionChannels = () => [...electron.invokeHandlers.keys()].filter((channel) => channel.startsWith("pixel-ext:"));

function openTab(service) {
  const webContents = Object.assign(new EventEmitter(), {
    id: 7,
    session,
    mainFrame: { url: "https://example.com/" },
    getURL: () => "https://example.com/",
    isDestroyed: () => false,
  });
  const host = { webContents, currentState: { url: "https://example.com/" }, cssSize: () => ({ width: 800, height: 600 }) };
  service.attach(host, { kind: "tab", tab: { id: "tab", windowId: "main", index: 0, active: true, focused: true } });
  return webContents;
}

test("with no extension installed nothing extension-specific is registered", async () => {
  const records = { list: () => [], get: () => null, update: () => null };
  const service = new ExtensionService(session, fakeEngine().engine, records, { storeName: null, nativeMessaging: null, systemNotifications: true });
  service.onActivate(() => installApis(service));
  await service.ready;
  assert.deepEqual(extensionPreloads(), []);
  assert.deepEqual(extensionChannels(), []);
  assert.equal(electron.ipcMain.listenerCount("pixel-ext:listen"), 0);

  const contents = openTab(service);
  assert.deepEqual(contents.eventNames(), ["destroyed"]);

  service.activate();
  assert.deepEqual(extensionPreloads().map((script) => script.type).sort(), ["frame", "service-worker"]);
  for (const event of ["did-start-navigation", "did-navigate", "did-fail-load", "page-title-updated"]) {
    assert.ok(contents.listenerCount(event) > 0, `tab already open is watched for ${event}`);
  }
  assert.equal(service.tabStates.peek(contents.id).reportedUrl, "https://example.com/");
  assert.equal(extensionChannels().length, API_METHODS.size);
  assert.ok(electron.ipcMain.listenerCount("pixel-ext:listen") > 0);
  assert.ok(session.serviceWorkers.listenerCount("running-status-changed") > 0);

  const channels = extensionChannels().length;
  service.activate();
  assert.equal(extensionChannels().length, channels);
  assert.equal(extensionPreloads().length, 2);
});
