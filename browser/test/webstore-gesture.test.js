const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.XDG_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tb-webstore-data-"));
process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tb-webstore-config-"));
const electron = require("./fake-electron.js");

const shared = require("shared");
const { WebStore, WEBSTORE_ORIGIN } = require("../dist/extensions/webstore.js");
const { USER_ACTIVATION_MS, listenForUserActivation } = require("../dist/extensions/user-activation.js");

const ID = "e".repeat(32);
const OTHER = "f".repeat(32);

const store = Object.assign(new EventEmitter(), { id: 7 });
const frame = { parent: null, origin: WEBSTORE_ORIGIN };
store.mainFrame = frame;
listenForUserActivation();
electron.app.emit("web-contents-created", {}, store);

function setup() {
  const prompts = [];
  const installs = [];
  const window = { host: { prompt: async (request) => (prompts.push(request.kind), true) } };
  const session = new electron.FakeSession("extensions");
  store.session = session;
  const service = {
    session,
    loadErrors: new Map(),
    get: () => null,
    onChange() {},
    tabRef: (id) => (id === store.id ? { window, tab: {} } : null),
    installer: {
      prepareFromStore: async (id) => (installs.push(id), { id }),
      installFromStore: async (id) => (installs.push(id), true),
      commit: async () => {},
      isInstalling: () => false,
      acceptNewPermissions: async () => {},
    },
    manager: {
      summary: () => ({ name: "x", warnings: [], hosts: [], permissions: [] }),
      setEnabled: async () => {},
      remove: async () => {},
      managementInfo: () => ({}),
    },
  };
  new WebStore(service);
  return { prompts, installs };
}

const call = (method, ...args) =>
  electron.invokeHandlers.get(`tb-webstore:${method}`)({ sender: store, senderFrame: frame }, ...args);

test("the Web Store only installs and uninstalls right after the user clicks or types in its page", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  shared.saveExtension({ id: OTHER, path: "/x", version: "1", name: "x", source: "webstore", enabled: true, disabledReason: null, pinned: false, grantedPermissions: [], grantedOrigins: [], shortcuts: {}, installedAt: 1, updatedAt: 1, lastUpdateCheck: null });
  const { prompts, installs } = setup();

  assert.deepEqual(await call("begin-install", { id: ID }), {
    result: "user_gesture_required",
    error: "This function must be called during a user gesture",
  });
  await assert.rejects(call("install", ID), /This function must be called during a user gesture/);
  await assert.rejects(call("management-uninstall", OTHER), /chrome.management.uninstall requires a user gesture./);
  store.emit("input-event", {}, { type: "mouseMove" });
  assert.equal((await call("begin-install", { id: ID })).result, "user_gesture_required");
  assert.deepEqual(installs, []);
  assert.deepEqual(prompts, []);

  store.emit("input-event", {}, { type: "mouseDown" });
  assert.deepEqual(await call("begin-install", { id: ID }), { result: "" });
  await call("management-uninstall", OTHER);
  assert.deepEqual(installs, [ID]);
  assert.deepEqual(prompts, ["remove"]);

  t.mock.timers.tick(USER_ACTIVATION_MS + 1);
  assert.equal((await call("begin-install", { id: ID })).result, "user_gesture_required");
});

test("only the Web Store's exact origin reaches webstorePrivate", async () => {
  store.emit("input-event", {}, { type: "mouseDown" });
  const invoke = electron.invokeHandlers.get("tb-webstore:begin-install");
  for (const origin of [
    "https://CHROMEWEBSTORE.google.com",
    "HTTPS://chromewebstore.google.com",
    "https://chromewebstore.google.com/",
    "https://chromewebstore.google.com.evil.test",
    "https://chromewebstore.google.com@evil.test",
    "http://chromewebstore.google.com",
  ]) {
    const spoofed = { ...frame, origin };
    const sender = Object.assign(new EventEmitter(), { id: store.id, session: store.session, mainFrame: spoofed });
    assert.throws(() => invoke({ sender, senderFrame: spoofed }, { id: ID }), /chrome.webstorePrivate is not available here/, origin);
  }
});
