const assert = require("node:assert/strict");
const { test } = require("node:test");

const { newRecord } = require("../dist/extensions/install.js");
const { ReplicaRecords } = require("../dist/extensions/records.js");

const ID = "a".repeat(32);

test("records from the app keep the engine's changes that the app has not received yet", () => {
  const sent = [];
  const replica = new ReplicaRecords([newRecord(ID, "/x", 0)], (id, change) => sent.push(change));
  replica.update(ID, { events: ["one"] });
  replica.update(ID, { events: ["one", "two"] });
  replica.replace([{ ...newRecord(ID, "/x", 0), onToolbar: false, events: ["one"] }], 1);
  assert.deepEqual(replica.get(ID).events, ["one", "two"]);
  assert.equal(replica.get(ID).onToolbar, false);
  replica.replace([{ ...newRecord(ID, "/x", 0), events: [] }], 2);
  assert.deepEqual(replica.get(ID).events, []);
  assert.equal(sent.length, 2);
});
