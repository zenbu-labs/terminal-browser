const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const electron = require("./fake-electron.js");
const { CALLS_WITHOUT_USER_ACTIVATION, PAGE_NOTIFY_MS, allowedInternalCall, guardInternalNavigation, installInternalApi, internalHostOf, isInternalUrl, pageNotifier } = require("../dist/pages/internal.js");
const { servePages } = require("../dist/pages/scheme.js");
const { INTERNAL_API, internalChannel } = require("../dist/pages/internal-api.js");
const { listenForUserActivation } = require("../dist/extensions/user-activation.js");

const tabs = new Set();
const isTab = (contents) => tabs.has(contents);

function call(origin, { session = electron.session.defaultSession, top = true, tab = true, activated = false } = {}) {
  const frameOf = (parent) => ({ origin, parent });
  const mainFrame = frameOf(null);
  const frame = top ? mainFrame : frameOf(mainFrame);
  const sender = Object.assign(new EventEmitter(), { session, mainFrame });
  electron.app.emit("web-contents-created", {}, sender);
  if (activated) sender.emit("input-event", {}, { type: "mouseDown" });
  if (tab) tabs.add(sender);
  return { sender, senderFrame: frame };
}

const handlers = Object.fromEntries(
  Object.entries(INTERNAL_API).map(([host, methods]) => [host, Object.fromEntries(methods.map((method) => [method, () => `${host}.${method}`]))]),
);
listenForUserActivation();
installInternalApi(handlers, isTab);
servePages(() => ({ cwd: process.cwd(), theme: null }));
guardInternalNavigation();
const ssh = electron.session.fromPartition("persist:ssh-host");

test("only the exact page's top frame in one of our tabs may call its API", () => {
  assert.equal(allowedInternalCall(call("terminal-browser://extensions"), "extensions", "list", isTab), true);
  assert.equal(allowedInternalCall(call("terminal-browser://start"), "extensions", "list", isTab), false);
  assert.equal(allowedInternalCall(call("https://evil.example"), "extensions", "list", isTab), false);
  assert.equal(allowedInternalCall(call("terminal-browser://extensions.evil"), "extensions", "list", isTab), false);
  assert.equal(allowedInternalCall(call("terminal-browser://extensions", { top: false }), "extensions", "list", isTab), false);
  assert.equal(allowedInternalCall(call("terminal-browser://extensions", { tab: false }), "extensions", "list", isTab), false);
  assert.equal(allowedInternalCall(call("terminal-browser://extensions", { session: ssh }), "extensions", "list", isTab), false);
  assert.equal(allowedInternalCall({ ...call("terminal-browser://extensions"), senderFrame: null }, "extensions", "list", isTab), false);
});

test("a frame origin only matches an internal page when it is Chromium's exact spelling", () => {
  for (const origin of ["TERMINAL-BROWSER://extensions", "terminal-browser://EXTENSIONS", "terminal-browser://extensions/", " terminal-browser://extensions", "terminal-browser:extensions"]) {
    assert.equal(allowedInternalCall(call(origin), "extensions", "list", isTab), false, origin);
  }
});

test("internal URLs are recognised in every spelling Chromium accepts", () => {
  for (const spelling of ["TERMINAL-BROWSER://Extensions/", "terminal-browser:\\\\extensions", "terminal-\tbrowser://extensions", "  terminal-browser:extensions"]) {
    assert.equal(isInternalUrl(spelling), true, spelling);
    assert.equal(internalHostOf(spelling), "extensions", spelling);
    const contents = new EventEmitter();
    electron.app.emit("web-contents-created", {}, contents);
    assert.equal(navigate(contents, spelling, { initiator: "https://evil.example" }), true, spelling);
  }
  assert.equal(internalHostOf("https://extensions/"), null);
});

test("the API only answers internal pages in the browsing session", async () => {
  const invoke = electron.invokeHandlers.get(internalChannel("extensions", "list"));
  assert.equal(await invoke(call("terminal-browser://extensions")), "extensions.list");
  assert.throws(() => invoke(call("terminal-browser://extensions", { session: ssh })), /Not allowed/);
  assert.throws(() => invoke(call("https://evil.example")), /Not allowed/);
  assert.throws(() => invoke(call("terminal-browser://extensions", { top: false })), /Not allowed/);
});

const MUTATING = {
  extensions: ["setEnabled", "remove", "setPinned", "loadUnpacked", "reload", "clearErrors", "setErrorCollection", "setUserScriptsAllowed", "openUrl", "setDeveloperMode", "setShortcut", "update", "importStart"],
};

test("every call that changes something needs the user's input in the page, reads don't", async () => {
  for (const [host, methods] of Object.entries(INTERNAL_API)) {
    const gated = methods.filter((method) => !CALLS_WITHOUT_USER_ACTIVATION[host].includes(method));
    assert.deepEqual(gated, MUTATING[host], host);
    for (const method of methods) {
      const invoke = electron.invokeHandlers.get(internalChannel(host, method));
      const page = `terminal-browser://${host}`;
      if (gated.includes(method)) {
        assert.throws(() => invoke(call(page)), /Not allowed/, `${host}.${method} without input`);
      } else {
        assert.equal(await invoke(call(page)), `${host}.${method}`, `${host}.${method} without input`);
      }
      assert.equal(await invoke(call(page, { activated: true })), `${host}.${method}`, `${host}.${method} after a click`);
      assert.throws(() => invoke(call("https://evil.example", { activated: true })), /Not allowed/, `${host}.${method} from the web`);
    }
  }
});

test("input that doesn't count as activation doesn't unlock a call", () => {
  const invoke = electron.invokeHandlers.get(internalChannel("extensions", "remove"));
  const event = call("terminal-browser://extensions");
  event.sender.emit("input-event", {}, { type: "mouseMove" });
  assert.throws(() => invoke(event), /Not allowed/);
});

test("the browsing session gets the internal page preload and the terminal-browser:// handler", () => {
  assert.ok(electron.session.defaultSession.preloads.some((script) => script.filePath.endsWith("internal-preload.js")));
  assert.ok(electron.protocol.handlers.has("terminal-browser"));
});

test("internal pages are served whatever the URL's spelling", async () => {
  const handler = electron.protocol.handlers.get("terminal-browser");
  const shouted = await handler({ url: "TERMINAL-BROWSER://EXTENSIONS" });
  assert.equal(shouted.status, 200);
  assert.match(await shouted.text(), /<title>Extensions<\/title>/);
});

test("internal pages refuse loads started by web pages and extensions", async () => {
  const handler = electron.protocol.handlers.get("terminal-browser");
  for (const initiatorOrigin of ["https://evil.example", `chrome-extension://${"a".repeat(32)}`]) {
    assert.equal((await handler({ url: "terminal-browser://extensions", initiatorOrigin })).status, 403, initiatorOrigin);
  }
  assert.equal((await handler({ url: "terminal-browser://extensions/?id=x", initiatorOrigin: "terminal-browser://extensions" })).status, 200);
});

function navigate(contents, url, { isMainFrame = true, initiator } = {}) {
  let prevented = false;
  contents.emit("will-frame-navigate", { url, isMainFrame, initiator: initiator && { origin: initiator }, preventDefault: () => (prevented = true) });
  return prevented;
}

test("web pages can't navigate to or frame internal pages", () => {
  const contents = new EventEmitter();
  electron.app.emit("web-contents-created", {}, contents);
  assert.equal(navigate(contents, "terminal-browser://extensions", { initiator: "https://evil.example" }), true);
  assert.equal(navigate(contents, "terminal-browser://extensions", { isMainFrame: false, initiator: "terminal-browser://start" }), true);
  assert.equal(navigate(contents, "terminal-browser://start", { initiator: "terminal-browser://extensions" }), false);
  assert.equal(navigate(contents, "terminal-browser://extensions"), false);
  assert.equal(navigate(contents, "https://example.com", { initiator: "https://evil.example" }), false);
});

function runPreload(href, { top = true } = {}) {
  const exposed = {};
  const location = new URL(href);
  const window = {};
  window.top = top ? window : {};
  const fakeElectron = {
    contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
    ipcRenderer: { invoke: async (channel) => channel, on() {} },
  };
  const source = fs.readFileSync(path.join(__dirname, "../dist/internal-preload.js"), "utf8");
  vm.runInNewContext(source, { require: () => fakeElectron, location, window, URL });
  return exposed.terminalBrowser ?? null;
}

test("the preload only exposes a page's own API to an internal top frame", async () => {
  const extensions = runPreload("terminal-browser://extensions/");
  assert.deepEqual(Object.keys(extensions).sort(), [...INTERNAL_API.extensions, "onChange"].sort());
  assert.equal(await extensions.list(), internalChannel("extensions", "list"));
  assert.equal(runPreload("terminal-browser://extensions/", { top: false }), null);
  assert.equal(runPreload("https://evil.example/"), null);
  assert.equal(runPreload("terminal-browser://start/"), null);
});

test("an open page hears about a change at once, and about a burst at most once per window", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sent = [];
  const page = { isDestroyed: () => false, getURL: () => "terminal-browser://extensions/", send: (channel) => sent.push(channel) };
  const other = { isDestroyed: () => false, getURL: () => "terminal-browser://start/", send: (channel) => sent.push(`start:${channel}`) };
  t.mock.method(electron.webContents, "getAllWebContents", () => [page, other]);
  const notify = pageNotifier("extensions");

  notify();
  t.mock.timers.tick(0);
  assert.deepEqual(sent, ["tb-internal:changed"]);

  for (let at = 0; at < PAGE_NOTIFY_MS - 50; at += 10) {
    notify();
    t.mock.timers.tick(10);
  }
  assert.equal(sent.length, 1);
  t.mock.timers.tick(50);
  assert.equal(sent.length, 2);

  t.mock.timers.tick(PAGE_NOTIFY_MS * 4);
  notify();
  t.mock.timers.tick(0);
  assert.equal(sent.length, 3);
  t.mock.timers.tick(PAGE_NOTIFY_MS * 4);
  assert.deepEqual(sent, ["tb-internal:changed", "tb-internal:changed", "tb-internal:changed"]);
});
