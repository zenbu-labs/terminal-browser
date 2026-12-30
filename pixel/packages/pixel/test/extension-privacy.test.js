const assert = require("node:assert/strict");
const { test } = require("node:test");

const electron = require("./fake-electron.js");
const { installPrivacy } = require("../dist/extensions/engine/api/privacy.js");
const { installChromeApis } = require("../dist/extensions/engine/preload.js");
const { API_SPEC, channelFor } = require("../dist/extensions/engine/protocol.js");
const { API_SCHEMAS } = require("../dist/extensions/engine/api-schemas.js");
const { Router } = require("../dist/extensions/engine/router.js");

const FIRST = "a".repeat(32);
const SECOND = "b".repeat(32);

function nativeEvent() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    hasListener: (fn) => listeners.has(fn),
  };
}

function harness() {
  const session = new electron.FakeSession("privacy");
  const loaded = new Map();
  const unloadListeners = new Set();
  const listeners = new Map();
  const deliveries = new Map();
  const router = new Router(session, (id) => loaded.get(id) ?? null);
  const service = {
    loaded,
    router,
    onUnload(fn) {
      unloadListeners.add(fn);
      return () => unloadListeners.delete(fn);
    },
    broadcast(event, argsFor) {
      for (const extension of loaded.values()) {
        if (!listeners.get(extension.id)?.has(event)) continue;
        const args = argsFor(extension);
        if (args) deliveries.get(extension.id)?.(event, args, undefined);
      }
    },
  };
  installPrivacy(service);

  const workerHandlers = new Map();
  function attach(id, permissions = ["privacy"]) {
    const extension = {
      id,
      hasApiPermission: (permission) => permissions.includes(permission),
    };
    loaded.set(id, extension);
    const worker = {
      scope: `chrome-extension://${id}/`,
      ipc: { handle: (channel, handler) => workerHandlers.set(`${id}:${channel}`, handler) },
    };
    router.wireWorker(worker);
    const listened = [];
    const unlistened = [];
    const runtime = {
      id,
      getManifest: () => ({ manifest_version: 3, name: id, version: "1", permissions }),
      onMessage: nativeEvent(),
      onMessageExternal: nativeEvent(),
      onConnect: nativeEvent(),
      onConnectExternal: nativeEvent(),
    };
    const chrome = { runtime };
    globalThis.chrome = chrome;
    globalThis.location = { protocol: "chrome-extension:", href: `chrome-extension://${id}/worker.js`, origin: `chrome-extension://${id}` };
    const bridge = {
      invoke(method, args) {
        const handler = workerHandlers.get(`${id}:${channelFor(method)}`);
        return Promise.resolve().then(() => handler({ session, serviceWorker: worker }, ...args));
      },
      listen(event) {
        listened.push(event);
        if (!listeners.has(id)) listeners.set(id, new Set());
        listeners.get(id).add(event);
      },
      unlisten(event) {
        unlistened.push(event);
        listeners.get(id)?.delete(event);
      },
      onEvent(listener) {
        deliveries.set(id, listener);
      },
      ready() {},
    };
    installChromeApis(bridge, true, API_SPEC, API_SCHEMAS);
    return { chrome, bridge, listened, unlistened };
  }

  function unload(id) {
    loaded.delete(id);
    listeners.delete(id);
    deliveries.delete(id);
    for (const fn of unloadListeners) fn(id);
  }

  return { attach, unload };
}

test("chrome.privacy is only exposed with the privacy permission and enforced by the router", async () => {
  const { attach } = harness();
  const denied = attach(FIRST, []);
  assert.equal(denied.chrome.privacy, undefined);
  await assert.rejects(
    () => denied.bridge.invoke("privacy.get", ["services.passwordSavingEnabled", {}]),
    /'privacy' permission is required to use chrome\.privacy\.get/,
  );

  const allowed = attach(SECOND, ["privacy"]);
  assert.equal(typeof allowed.chrome.privacy.services.passwordSavingEnabled.get, "function");
  assert.equal(typeof allowed.chrome.privacy.services.autofillEnabled.set, "function");
  assert.equal(typeof allowed.chrome.privacy.services.autofillAddressEnabled.clear, "function");
  assert.equal(typeof allowed.chrome.privacy.services.autofillCreditCardEnabled.clear, "function");
});

test("privacy.services settings get, set, clear and notify listeners via promises and callbacks", async () => {
  const { attach } = harness();
  const { chrome, listened, unlistened } = attach(FIRST);
  const { passwordSavingEnabled, autofillEnabled } = chrome.privacy.services;

  const initial = await new Promise((resolve) => passwordSavingEnabled.get({}, resolve));
  assert.deepEqual(initial, { value: false, levelOfControl: "controllable_by_this_extension" });

  const passwordEvents = [];
  const autofillEvents = [];
  const onPasswordChange = (details) => passwordEvents.push(details);
  const onAutofillChange = (details) => autofillEvents.push(details);
  passwordSavingEnabled.onChange.addListener(onPasswordChange);
  autofillEnabled.onChange.addListener(onAutofillChange);
  assert.deepEqual(listened, ["privacy.onChange"]);
  assert.equal(passwordSavingEnabled.onChange.hasListener(onPasswordChange), true);

  await passwordSavingEnabled.set({ value: true });
  assert.deepEqual(await passwordSavingEnabled.get({}), { value: true, levelOfControl: "controlled_by_this_extension" });
  assert.deepEqual(passwordEvents, [{ value: true, levelOfControl: "controlled_by_this_extension" }]);
  assert.deepEqual(autofillEvents, []);

  await passwordSavingEnabled.clear({});
  assert.deepEqual(await passwordSavingEnabled.get({}), { value: false, levelOfControl: "controllable_by_this_extension" });
  assert.deepEqual(passwordEvents, [
    { value: true, levelOfControl: "controlled_by_this_extension" },
    { value: false, levelOfControl: "controllable_by_this_extension" },
  ]);

  passwordSavingEnabled.onChange.removeListener(onPasswordChange);
  assert.deepEqual(unlistened, []);
  autofillEnabled.onChange.removeListener(onAutofillChange);
  assert.deepEqual(unlistened, ["privacy.onChange"]);
});

test("another extension's override updates levelOfControl and clears when unloaded", async () => {
  const { attach, unload } = harness();
  const first = attach(FIRST);
  const second = attach(SECOND);
  const seen = [];
  first.chrome.privacy.services.passwordSavingEnabled.onChange.addListener((details) => seen.push(details));

  await first.chrome.privacy.services.passwordSavingEnabled.set({ value: false });
  await second.chrome.privacy.services.passwordSavingEnabled.set({ value: true });
  assert.deepEqual(await first.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: true,
    levelOfControl: "controlled_by_other_extensions",
  });

  unload(SECOND);
  assert.deepEqual(await first.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: false,
    levelOfControl: "controlled_by_this_extension",
  });
  assert.deepEqual(seen, [
    { value: false, levelOfControl: "controlled_by_this_extension" },
    { value: true, levelOfControl: "controlled_by_other_extensions" },
    { value: false, levelOfControl: "controlled_by_this_extension" },
  ]);
});

test("invalid setting arguments throw synchronously and incognito preferences are rejected", async () => {
  const { attach } = harness();
  const { passwordSavingEnabled } = attach(FIRST).chrome.privacy.services;

  assert.throws(() => passwordSavingEnabled.set({ value: "yes" }), {
    name: "TypeError",
    message: /Invalid type: expected boolean, found string/,
  });
  assert.throws(() => passwordSavingEnabled.set({}), {
    name: "TypeError",
    message: /Missing required property 'value'/,
  });
  assert.throws(() => passwordSavingEnabled.clear({ scope: "invalid" }), {
    name: "TypeError",
    message: /Value must be one of/,
  });
  assert.throws(() => passwordSavingEnabled.onChange.addListener(() => {}, {}), { name: "TypeError" });

  await assert.rejects(() => passwordSavingEnabled.get({ incognito: true }), /incognito preferences/);
  await assert.rejects(
    () => passwordSavingEnabled.set({ value: false, scope: "incognito_persistent" }),
    /incognito preferences/,
  );
  await assert.rejects(() => passwordSavingEnabled.clear({ scope: "incognito_session_only" }), /incognito preferences/);
});
