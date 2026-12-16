const assert = require("node:assert/strict");
const { test } = require("node:test");

const { TabDialogs } = require("../dist/session/dialogs.js");

function dialogs(events = []) {
  return new TabDialogs({
    requestRender: () => {},
    opened: (tabId) => events.push(`opened ${tabId}`),
    answered: (tabId) => events.push(`answered ${tabId}`),
  });
}

function ask(type, overrides = {}) {
  return {
    type,
    message: "Delete everything?",
    defaultText: "",
    origin: "http://127.0.0.1:4321",
    embedder: "http://127.0.0.1:4321",
    reload: false,
    signal: new AbortController().signal,
    ...overrides,
  };
}

test("the dialog names the site that opened it, as chrome does", () => {
  const queue = dialogs();
  queue.request(1, ask("alert"));
  queue.request(2, ask("alert", { origin: "https://ads.example", embedder: "https://news.example" }));
  queue.request(3, ask("alert", { origin: "file://", embedder: "file://" }));
  queue.request(4, ask("alert", { origin: "null", embedder: "" }));
  assert.deepEqual(queue.view(1).source, { kind: "site", host: "127.0.0.1:4321" });
  assert.deepEqual(queue.view(2).source, { kind: "embedded", host: "ads.example" });
  assert.deepEqual(queue.view(3).source, { kind: "page" });
  assert.deepEqual(queue.view(4).source, { kind: "page" });
});

test("each tab answers its own dialogs, one at a time", async () => {
  const events = [];
  const queue = dialogs(events);
  const first = queue.request(1, ask("prompt", { defaultText: "anon" }));
  const second = queue.request(1, ask("confirm"));
  const other = queue.request(2, ask("confirm"));
  assert.equal(queue.view(1).type, "prompt");
  assert.equal(queue.view(1).text, "anon");
  queue.type(1, "rob");
  assert.equal(queue.view(1).text, "rob");
  queue.answer(1, true);
  assert.deepEqual(await first, { accepted: true, text: "rob" });
  assert.equal(queue.view(1).type, "confirm");
  queue.answer(1, false);
  assert.equal((await second).accepted, false);
  assert.equal(queue.has(1), false);
  assert.equal(queue.has(2), true);
  queue.closed(2);
  assert.equal((await other).accepted, false);
  assert.deepEqual(events, ["opened 1", "opened 2", "opened 1", "answered 1", "answered 2"]);
});

test("a dialog the page no longer waits for disappears", async () => {
  const queue = dialogs();
  const cancel = new AbortController();
  const pending = queue.request(1, ask("alert", { signal: cancel.signal }));
  cancel.abort();
  assert.equal((await pending).accepted, false);
  assert.equal(queue.view(1), null);
});
