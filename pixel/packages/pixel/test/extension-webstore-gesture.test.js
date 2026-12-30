const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const electron = require("./fake-electron.js");
electron.app.getPath = () => fs.mkdtempSync(path.join(os.tmpdir(), "pixel-webstore-"));

const { WebStore, WEBSTORE_ORIGIN } = require("../dist/extensions/engine/webstore.js");
const { USER_ACTIVATION_MS, listenForUserActivation } = require("../dist/extensions/engine/user-activation.js");

const ID = "e".repeat(32);
const OTHER = "f".repeat(32);

const store = Object.assign(new EventEmitter(), { id: 7 });
const frame = { parent: null, origin: WEBSTORE_ORIGIN };
store.mainFrame = frame;
listenForUserActivation();
electron.app.emit("web-contents-created", {}, store);

function setup(records = [], accept = true) {
  const prompts = [];
  const installs = [];
  electron.invokeHandlers.clear();
  const session = new electron.FakeSession("extensions");
  store.session = session;
  const service = {
    session,
    loadErrors: new Map(),
    records: { list: () => records, get: (id) => records.find((record) => record.id === id) ?? null },
    get: () => null,
    onChange() {},
    tabRef: (id) => (id === store.id ? { window: { key: "main" }, tab: {} } : null),
    manager: { describe: () => ({}) },
    app: {
      beginInstall: async (id) => (installs.push(id), { result: "" }),
      completeInstall: async () => {},
      prompt: async (request) => (prompts.push([request.kind, request.windowId]), accept),
      setEnabled: async (id, enabled) => void (records.find((record) => record.id === id).enabled = enabled),
      removeExtension: async (id) => void records.splice(records.findIndex((record) => record.id === id), 1),
    },
  };
  new WebStore(service, "My App");
  return { prompts, installs, session };
}

const call = (method, ...args) =>
  electron.invokeHandlers.get(`pixel-webstore:${method}`)({ sender: store, senderFrame: frame }, ...args);

test("the Web Store only installs and uninstalls right after the user clicks or types in its page", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { prompts, installs } = setup([{ id: OTHER, path: "/x", name: "x", enabled: true, disabledReason: null }]);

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
  assert.deepEqual(prompts, [["remove", "main"]]);

  t.mock.timers.tick(USER_ACTIVATION_MS + 1);
  assert.equal((await call("begin-install", { id: ID })).result, "user_gesture_required");
});

test("the Web Store page only turns an extension on or off after input and the user's approval", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 2_000_000 });
  const record = { id: OTHER, path: "/x", name: "x", enabled: true, disabledReason: null };
  const refusing = setup([record], false);
  await assert.rejects(call("management-set-enabled", OTHER, false), /requires a user gesture/);
  assert.deepEqual(refusing.prompts, []);
  store.emit("input-event", {}, { type: "mouseDown" });
  await assert.rejects(call("management-set-enabled", OTHER, false), /User cancelled/);
  assert.equal(record.enabled, true);

  const accepting = setup([record]);
  await call("management-set-enabled", OTHER, true);
  assert.deepEqual(accepting.prompts, []);
  await call("management-set-enabled", OTHER, false);
  assert.equal(record.enabled, false);
  await call("management-set-enabled", OTHER, true);
  assert.equal(record.enabled, true);
  assert.deepEqual(accepting.prompts, [["disable", "main"], ["enable", "main"]]);
});

test("only the Web Store's exact origin reaches webstorePrivate", async () => {
  store.emit("input-event", {}, { type: "mouseDown" });
  const invoke = electron.invokeHandlers.get("pixel-webstore:begin-install");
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
