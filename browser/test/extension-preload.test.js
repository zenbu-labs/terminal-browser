const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { contextBridge: {}, ipcRenderer: {} };
  return load.call(this, request, ...rest);
};

const { installChromeApis } = require("../dist/extensions/preload.js");
const { API_SPEC } = require("../dist/extensions/protocol.js");
const { API_SCHEMAS } = require("../dist/extensions/api-schemas.js");

const ID = "abcdefghijklmnopabcdefghijklmnop";

function nativeEvent() {
  const listeners = new Set();
  return {
    listeners,
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    hasListener: (fn) => listeners.has(fn),
  };
}

// Runs the preload's chrome.* setup in a fake extension context and returns
// what the extension's own code would see.
function context({ manifest = {}, isWorker = true } = {}) {
  const invoked = [];
  let deliver = null;
  const runtime = {
    id: ID,
    getManifest: () => ({ manifest_version: 3, name: "x", version: "1", ...manifest }),
    onMessage: nativeEvent(),
    onMessageExternal: nativeEvent(),
    onConnect: nativeEvent(),
    onConnectExternal: nativeEvent(),
  };
  const chrome = { runtime };
  globalThis.chrome = chrome;
  globalThis.location = { protocol: "chrome-extension:", href: `chrome-extension://${ID}/page.html`, origin: `chrome-extension://${ID}` };
  const bridge = {
    invoke: (method, args) => {
      invoked.push([method, args]);
      return Promise.resolve(method === "runtime.watchSenderTabs" ? { tabs: [] } : undefined);
    },
    listen() {},
    unlisten() {},
    onEvent: (listener) => (deliver = listener),
    ready() {},
  };
  installChromeApis(bridge, isWorker, API_SPEC, API_SCHEMAS);
  return { chrome, invoked, fire: (name, args) => deliver(name, args, undefined) };
}

test("calls with the wrong argument types throw synchronously with Chrome's message", () => {
  const { chrome, invoked } = context();
  assert.throws(() => chrome.tabs.get("x"), {
    name: "TypeError",
    message: "Error in invocation of tabs.get(integer tabId, optional function callback): No matching signature.",
  });
  assert.throws(() => chrome.tabs.get(-1), {
    message: "Error in invocation of tabs.get(integer tabId, optional function callback): Error at parameter 'tabId': Value must be at least 0.",
  });
  assert.throws(() => chrome.tabs.query({ active: "yes" }), {
    message:
      "Error in invocation of tabs.query(object queryInfo, optional function callback): Error at parameter 'queryInfo': Error at property 'active': Invalid type: expected boolean, found string.",
  });
  assert.throws(() => chrome.tabs.query({ nope: 1 }), /Unexpected property: 'nope'\./);
  assert.equal(invoked.filter(([method]) => !method.startsWith("runtime.")).length, 0);
});

test("optional arguments can be left out anywhere, like in Chrome", () => {
  const { chrome, invoked } = context();
  chrome.tabs.update({ url: "https://a.test/" });
  chrome.tabs.update(1, { muted: true }, () => {});
  chrome.tabs.query({}, () => {});
  chrome.windows.getAll(undefined);
  assert.deepEqual(
    invoked.filter(([method]) => method.startsWith("tabs.") || method.startsWith("windows.")).map(([method]) => method),
    ["tabs.update", "tabs.update", "tabs.query", "windows.getAll"],
  );
  assert.throws(() => chrome.tabs.update(1, { muted: true }, () => {}, "extra"), /No matching signature/);
});

test("a listener that isn't a function is ignored without an error, like Chrome", () => {
  const { chrome } = context();
  assert.doesNotThrow(() => chrome.tabs.onUpdated.addListener("nope"));
  assert.equal(chrome.tabs.onUpdated.hasListeners(), false);
  assert.throws(() => chrome.tabs.onUpdated.addListener(() => {}, { url: [] }), { name: "TypeError" });
});

test("without the management permission only the calls about the extension itself exist", () => {
  const own = context().chrome.management;
  assert.deepEqual(Object.keys(own).sort(), ["getPermissionWarningsByManifest", "getSelf", "uninstallSelf"]);
  const full = context({ manifest: { permissions: ["management"] } }).chrome.management;
  assert.equal(typeof full.getAll, "function");
  assert.equal(typeof full.onUninstalled.addListener, "function");
});

test("chrome.action only exists with an action manifest key", () => {
  assert.equal(context().chrome.action, undefined);
  assert.equal(typeof context({ manifest: { action: {} } }).chrome.action.setTitle, "function");
});

test("message senders get the tab chrome.tabs reports, and senders that aren't tabs stay as they are", async () => {
  const { chrome, fire } = context();
  const seen = [];
  chrome.runtime.onMessage.addListener((message, sender) => seen.push(sender));
  await new Promise((resolve) => setImmediate(resolve));
  fire("runtime.senderTabs", [{ tabs: [{ id: 3, windowId: 1, index: 0 }] }]);
  const [wrapped] = chrome.runtime.onMessage.listeners;
  wrapped("hi", { id: ID, url: "u", origin: "o" }, () => {});
  wrapped("hi", { id: ID, url: "u", origin: "o", tab: { id: 3 }, frameId: 0, documentId: "d", documentLifecycle: "active" }, () => {});
  assert.deepEqual(Object.keys(seen[0]).sort(), ["id", "origin", "url"]);
  assert.equal(seen[1].tab.windowId, 1);
  assert.equal(seen[1].frameId, 0);
});

test("chrome.extension matches Chrome's members", () => {
  const { chrome } = context();
  assert.deepEqual(chrome.extension.ViewType, { TAB: "tab", POPUP: "popup" });
  assert.equal(chrome.extension.setUpdateUrlData("a=1"), undefined);
  assert.throws(() => chrome.extension.setUpdateUrlData("x".repeat(1025)), /String must have at most 1024 characters/);
  assert.equal(chrome.extension.getViews, undefined);
});

test("MV3 extensions don't see MV2-only tab events or internal window methods", () => {
  const { chrome } = context();
  assert.equal(chrome.tabs.onActiveChanged, undefined);
  assert.equal(chrome.tabs.SPLIT_VIEW_ID_NONE, -1);
  assert.equal(chrome.windows.closeSelf, undefined);
  assert.equal(typeof context({ manifest: { manifest_version: 2 } }).chrome.tabs.onActiveChanged.addListener, "function");
});

