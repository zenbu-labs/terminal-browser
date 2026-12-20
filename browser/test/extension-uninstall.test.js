const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

process.env.XDG_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tb-uninstall-data-"));
process.env.XDG_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tb-uninstall-config-"));
require("./fake-electron.js");

const shared = require("shared");
const { ExtensionManager } = require("../dist/extensions/manage.js");

const ID = "d".repeat(32);

function save(id, dir) {
  shared.saveExtension({ id, path: dir, version: "1", name: "x", source: "crx", enabled: true, disabledReason: null, pinned: false, grantedPermissions: [], grantedOrigins: [], shortcuts: {}, installedAt: 1, updatedAt: 1, lastUpdateCheck: null });
}

function fakeService() {
  const seen = [];
  const opened = [];
  const watchers = [
    { id: "watcher", hasApiPermission: (permission) => permission === "management" },
    { id: "bystander", hasApiPermission: () => false },
  ];
  return {
    seen,
    opened,
    errors: new Map([[ID, ["boom"]]]),
    loadErrors: new Map([[ID, "bad manifest"]]),
    session: { clearStorageData: async (options) => seen.push(["clearStorageData", options.origin]) },
    async unload(id) {
      seen.push(["unload", id, shared.getExtension(id) !== null]);
    },
    uninstalled(id) {
      seen.push(["uninstalled", id, shared.getExtension(id) !== null]);
    },
    broadcast(event, argsFor) {
      for (const extension of watchers) {
        const args = argsFor(extension);
        if (args) seen.push([event, extension.id, ...args]);
      }
    },
    lastFocusedWindow: () => ({ host: { tabs: { create: (url, active) => opened.push([url, active]) } } }),
    changed: () => seen.push(["changed"]),
  };
}

test("removing an extension unloads it first and announces the uninstall once its record is gone", async () => {
  const dir = path.join(shared.EXTENSIONS_DIR, ID, "1.0");
  fs.mkdirSync(dir, { recursive: true });
  save(ID, dir);
  const service = fakeService();
  const manager = new ExtensionManager(service);
  manager.setUninstallUrl(ID, "https://example.com/bye");

  await manager.remove(ID);

  assert.deepEqual(service.seen, [
    ["unload", ID, true],
    ["uninstalled", ID, false],
    ["clearStorageData", `chrome-extension://${ID}`],
    ["management.onUninstalled", "watcher", ID],
    ["changed"],
  ]);
  assert.equal(shared.getExtension(ID), null);
  assert.equal(service.errors.has(ID), false);
  assert.equal(service.loadErrors.has(ID), false);
  assert.equal(fs.existsSync(path.join(shared.EXTENSIONS_DIR, ID)), false);
  assert.deepEqual(service.opened, [["https://example.com/bye", true]]);
});

test("removing an extension kept outside terminal-browser's own folder leaves that folder alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-uninstall-unpacked-"));
  save(ID, dir);
  const service = fakeService();
  await new ExtensionManager(service).remove(ID);
  assert.ok(fs.existsSync(dir));
  assert.deepEqual(service.opened, []);
});

test("removing an extension that isn't installed fails", async () => {
  await assert.rejects(() => new ExtensionManager(fakeService()).remove("e".repeat(32)), /No extension with id/);
});
