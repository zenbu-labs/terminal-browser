const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");

require("./fake-electron.js");
const { ExtensionController } = require("../dist/extensions/create.js");
const { ExtensionManagement } = require("../dist/extensions/engine/manage.js");
const { extensionDir, fakeEngine, memoryState } = require("./extension-kit.js");

const ID = "d".repeat(32);

function record(id, dir, source, uninstallUrl = null) {
  return {
    id,
    path: dir,
    version: "1",
    source,
    enabled: true,
    acceptedPermissions: { api: [], hosts: [] },
    shortcuts: {},
    allowUserScripts: false,
    allowFileAccess: false,
    internal: { name: "x", disabledReason: null, onToolbar: true, uninstallUrl },
  };
}

function setup(source) {
  const state = memoryState();
  const dir = extensionDir();
  state.save(record(ID, dir, source, "https://example.com/bye"));
  const opened = [];
  const controller = new ExtensionController({ state, tabs: { create: (request) => opened.push(request) } });
  const seen = [];
  const { engine } = fakeEngine({
    unload: (id) => seen.push(["unload", id, state.list().length]),
    removed: (id) => seen.push(["removed", id, state.list().length]),
  });
  controller.connect(engine);
  return { controller, dir, opened, seen, state };
}

test("removing an extension unloads it first and announces the uninstall once its record is gone", async () => {
  const { controller, dir, opened, seen, state } = setup("store");
  await controller.remove(ID);
  assert.deepEqual(seen, [["unload", ID, 1], ["removed", ID, 0]]);
  assert.deepEqual(state.list(), []);
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(opened, [{ url: "https://example.com/bye", active: true, windowId: null, extensionId: ID }]);
});

test("removing an unpacked extension leaves the developer's folder alone", async () => {
  const { controller, dir } = setup("unpacked");
  await controller.remove(ID);
  assert.ok(fs.existsSync(dir));
});

test("removing an extension that isn't installed fails", async () => {
  await assert.rejects(setup("store").controller.remove("e".repeat(32)), /No extension with id/);
});

test("the browser clears a removed extension's data and tells extensions with the management permission", async () => {
  const seen = [];
  const watchers = [
    { id: "watcher", hasApiPermission: (permission) => permission === "management" },
    { id: "bystander", hasApiPermission: () => false },
  ];
  const service = {
    errors: new Map([[ID, ["boom"]]]),
    loadErrors: new Map([[ID, "bad manifest"]]),
    session: { clearStorageData: async (options) => seen.push(["clearStorageData", options.origin]) },
    unload: async (id) => seen.push(["unload", id]),
    uninstalled: (id) => seen.push(["uninstalled", id]),
    broadcast(event, argsFor) {
      for (const extension of watchers) {
        const args = argsFor(extension);
        if (args) seen.push([event, extension.id, ...args]);
      }
    },
    changed: () => seen.push(["changed"]),
  };
  await new ExtensionManagement(service).removed(ID);
  assert.deepEqual(seen, [
    ["unload", ID],
    ["uninstalled", ID],
    ["clearStorageData", `chrome-extension://${ID}`],
    ["management.onUninstalled", "watcher", ID],
    ["changed"],
  ]);
  assert.equal(service.errors.has(ID), false);
  assert.equal(service.loadErrors.has(ID), false);
});

test("reloading an unpacked extension installs it again, as in Chrome, and reloading a store extension doesn't", async () => {
  for (const [source, reason] of [["unpacked", "update"], ["store", null]]) {
    const state = memoryState();
    state.save(record(ID, extensionDir(), source));
    const controller = new ExtensionController({ state });
    const { engine, calls } = fakeEngine();
    controller.connect(engine);
    await controller.reload(ID);
    assert.deepEqual(calls.at(-1), ["load", ID, reason, "1"]);
  }
});
