const assert = require("node:assert/strict");
const { test } = require("node:test");

require("./fake-electron.js");
const { ExtensionManagement } = require("../dist/extensions/engine/manage.js");
const { newRecord } = require("../dist/extensions/install.js");

const ID = "a".repeat(32);

function setup() {
  let record = { ...newRecord(ID, "/x", 0), version: "1.0" };
  const events = [];
  const service = {
    records: {
      get: () => record,
      update: (_id, change) => (record = { ...record, ...change }),
    },
    load: async (loaded) => ({ id: ID, record: loaded, manifest: { version: loaded.version }, hosts: [], apis: [], url: () => "" }),
    events: { dispatchWaking: async (_id, event, [details]) => events.push([event, details]) },
    broadcast() {},
  };
  const manager = new ExtensionManagement(service);
  return { events, start: () => manager.start(record), change: (change) => (record = { ...record, ...change }), enable: () => manager.setEnabled(ID, true) };
}

test("an extension installed while the browser was closed hears about it once, at the next start", async () => {
  const { events, start, change } = setup();
  await start();
  await start();
  assert.deepEqual(events, [["runtime.onInstalled", { reason: "install" }]]);
  change({ version: "2.0" });
  await start();
  await start();
  assert.deepEqual(events.slice(1), [["runtime.onInstalled", { reason: "update", previousVersion: "1.0" }]]);
});

test("an extension installed turned off hears about it when it is first turned on", async () => {
  const { events, enable } = setup();
  await enable();
  await enable();
  assert.deepEqual(events, [["runtime.onInstalled", { reason: "install" }]]);
});
