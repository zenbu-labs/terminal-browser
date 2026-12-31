const assert = require("node:assert/strict");
const { test } = require("node:test");

const electron = require("./fake-electron.js");
const { ExtensionController } = require("../dist/extensions/create.js");
const { installPrivacy } = require("../dist/extensions/engine/api/privacy.js");
const { PrivacyStore } = require("../dist/extensions/engine/privacy.js");
const { installChromeApis } = require("../dist/extensions/engine/preload.js");
const { API_SPEC, channelFor } = require("../dist/extensions/engine/protocol.js");
const { API_SCHEMAS } = require("../dist/extensions/engine/api-schemas.js");
const { Router } = require("../dist/extensions/engine/router.js");
const { memoryState, snapshot } = require("./extension-kit.js");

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

function harness({ privacyDefault } = {}) {
  const session = new electron.FakeSession("privacy");
  const loaded = new Map();
  const unloadListeners = new Set();
  const listeners = new Map();
  const deliveries = new Map();
  const snapshots = [];
  const router = new Router(session, (id) => loaded.get(id) ?? null);
  const service = {
    loaded,
    router,
    app: {
      privacyDefault: privacyDefault ?? (() => undefined),
    },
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
    changed() {
      snapshots.push(service.privacy.snapshot());
    },
  };
  service.privacy = new PrivacyStore(service);
  installPrivacy(service);

  const workerHandlers = new Map();
  let nextInstalledAt = 1_000;
  function attach(id, permissions = ["privacy"], installedAt = nextInstalledAt) {
    nextInstalledAt = Math.max(nextInstalledAt, installedAt) + 1_000;
    const extension = {
      id,
      record: { installedAt },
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

  return { attach, unload, service, snapshots };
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

test("most recently installed extension wins regardless of write order and newer extensions remain controllable", async () => {
  const { attach, unload } = harness();
  const newer = attach(SECOND, ["privacy"], 2_000);
  const older = attach(FIRST, ["privacy"], 1_000);
  const olderSeen = [];
  const newerSeen = [];
  older.chrome.privacy.services.passwordSavingEnabled.onChange.addListener((details) => olderSeen.push(details));
  newer.chrome.privacy.services.passwordSavingEnabled.onChange.addListener((details) => newerSeen.push(details));

  await older.chrome.privacy.services.passwordSavingEnabled.set({ value: true });
  assert.deepEqual(await older.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: true,
    levelOfControl: "controlled_by_this_extension",
  });
  assert.deepEqual(await newer.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: true,
    levelOfControl: "controllable_by_this_extension",
  });

  await newer.chrome.privacy.services.passwordSavingEnabled.set({ value: false });
  assert.deepEqual(await newer.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: false,
    levelOfControl: "controlled_by_this_extension",
  });
  assert.deepEqual(await older.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: false,
    levelOfControl: "controlled_by_other_extensions",
  });

  await older.chrome.privacy.services.passwordSavingEnabled.set({ value: true });
  assert.deepEqual(await newer.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: false,
    levelOfControl: "controlled_by_this_extension",
  });
  assert.deepEqual(await older.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: false,
    levelOfControl: "controlled_by_other_extensions",
  });

  unload(SECOND);
  assert.deepEqual(await older.chrome.privacy.services.passwordSavingEnabled.get({}), {
    value: true,
    levelOfControl: "controlled_by_this_extension",
  });
  assert.deepEqual(olderSeen, [
    { value: true, levelOfControl: "controlled_by_this_extension" },
    { value: false, levelOfControl: "controlled_by_other_extensions" },
    { value: true, levelOfControl: "controlled_by_this_extension" },
  ]);
  assert.deepEqual(newerSeen, [
    { value: true, levelOfControl: "controllable_by_this_extension" },
    { value: false, levelOfControl: "controlled_by_this_extension" },
  ]);
});

test("regular and regular_only scopes are stored independently and regular_only falls back to regular", async () => {
  const { attach } = harness();
  const { passwordSavingEnabled } = attach(FIRST).chrome.privacy.services;

  await passwordSavingEnabled.set({ value: true });
  await passwordSavingEnabled.clear({ scope: "regular_only" });
  assert.deepEqual(await passwordSavingEnabled.get({}), {
    value: true,
    levelOfControl: "controlled_by_this_extension",
  });

  await passwordSavingEnabled.set({ value: false, scope: "regular_only" });
  assert.deepEqual(await passwordSavingEnabled.get({}), {
    value: false,
    levelOfControl: "controlled_by_this_extension",
  });

  await passwordSavingEnabled.clear({ scope: "regular_only" });
  assert.deepEqual(await passwordSavingEnabled.get({}), {
    value: true,
    levelOfControl: "controlled_by_this_extension",
  });

  await passwordSavingEnabled.clear({ scope: "regular" });
  assert.deepEqual(await passwordSavingEnabled.get({}), {
    value: false,
    levelOfControl: "controllable_by_this_extension",
  });

  await passwordSavingEnabled.set({ value: true, scope: "regular_only" });
  await passwordSavingEnabled.clear({ scope: "regular" });
  assert.deepEqual(await passwordSavingEnabled.get({}), {
    value: true,
    levelOfControl: "controlled_by_this_extension",
  });
});

test("host privacy defaults and snapshots reflect searchSuggestEnabled overrides and clear cleanly", async () => {
  const { attach, unload, service, snapshots } = harness({
    privacyDefault: (key) => (key === "services.searchSuggestEnabled" ? true : undefined),
  });
  const { searchSuggestEnabled } = attach(FIRST).chrome.privacy.services;

  assert.deepEqual(await searchSuggestEnabled.get({}), {
    value: true,
    levelOfControl: "controllable_by_this_extension",
  });
  assert.deepEqual(service.privacy.snapshot(), {});

  await searchSuggestEnabled.set({ value: false });
  assert.deepEqual(await searchSuggestEnabled.get({}), {
    value: false,
    levelOfControl: "controlled_by_this_extension",
  });
  assert.deepEqual(snapshots.at(-1), { "services.searchSuggestEnabled": false });

  const controller = new ExtensionController({ state: memoryState() });
  controller.changed(snapshot([FIRST], { privacy: service.privacy.snapshot() }));
  assert.equal(controller.privacySetting("services.searchSuggestEnabled"), false);
  assert.equal(controller.privacySetting("services.passwordSavingEnabled"), null);

  unload(FIRST);
  assert.deepEqual(snapshots.at(-1), {});
  controller.changed(snapshot([], { privacy: service.privacy.snapshot() }));
  assert.equal(controller.privacySetting("services.searchSuggestEnabled"), null);
});

test("pending privacy.set does not recreate an override if the extension unloads or reloads before default lookup resolves", async () => {
  const lookups = [];
  const waiters = [];
  const nextLookup = () =>
    lookups.length > 0
      ? Promise.resolve(lookups.shift())
      : new Promise((resolve) => {
          waiters.push(resolve);
        });
  const { attach, unload, service } = harness({
    privacyDefault: () =>
      new Promise((resolve) => {
        if (waiters.length > 0) waiters.shift()(resolve);
        else lookups.push(resolve);
      }),
  });

  const firstInstance = attach(FIRST);
  const pendingUnload = firstInstance.chrome.privacy.services.searchSuggestEnabled.set({ value: false });
  const resolveFirst = await nextLookup();
  unload(FIRST);
  resolveFirst(true);
  await pendingUnload;
  assert.deepEqual(service.privacy.snapshot(), {});

  const secondInstance = attach(FIRST);
  const pendingReload = secondInstance.chrome.privacy.services.searchSuggestEnabled.set({ value: false });
  const resolveSecond = await nextLookup();
  unload(FIRST);
  const reloadedInstance = attach(FIRST);
  resolveSecond(true);
  await pendingReload;
  assert.deepEqual(service.privacy.snapshot(), {});

  const pendingGet = reloadedInstance.chrome.privacy.services.searchSuggestEnabled.get({});
  const resolveThird = await nextLookup();
  resolveThird(true);
  assert.deepEqual(await pendingGet, { value: true, levelOfControl: "controllable_by_this_extension" });
});

test("host default changes fire onChange only when no extension override masks the effective value", async () => {
  let hostValue = true;
  const { attach, service } = harness({
    privacyDefault: (key) => (key === "services.searchSuggestEnabled" ? hostValue : undefined),
  });
  const { searchSuggestEnabled } = attach(FIRST).chrome.privacy.services;
  const seen = [];
  searchSuggestEnabled.onChange.addListener((details) => seen.push(details));

  assert.deepEqual(await searchSuggestEnabled.get({}), { value: true, levelOfControl: "controllable_by_this_extension" });

  hostValue = false;
  service.privacy.hostDefaultChanged("services.searchSuggestEnabled", false);
  service.privacy.hostDefaultChanged("services.searchSuggestEnabled", false);
  assert.deepEqual(seen, [{ value: false, levelOfControl: "controllable_by_this_extension" }]);

  await searchSuggestEnabled.set({ value: true });
  hostValue = true;
  service.privacy.hostDefaultChanged("services.searchSuggestEnabled", true);
  hostValue = false;
  service.privacy.hostDefaultChanged("services.searchSuggestEnabled", false);
  assert.deepEqual(seen, [
    { value: false, levelOfControl: "controllable_by_this_extension" },
    { value: true, levelOfControl: "controlled_by_this_extension" },
  ]);

  await searchSuggestEnabled.clear({});
  assert.deepEqual(seen, [
    { value: false, levelOfControl: "controllable_by_this_extension" },
    { value: true, levelOfControl: "controlled_by_this_extension" },
    { value: false, levelOfControl: "controllable_by_this_extension" },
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
