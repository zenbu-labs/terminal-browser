const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

// input.js imports electron for clipboard access, which only exists inside the Electron runtime.
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? {} : load.call(this, request, ...rest);
};

const { PageInput } = require("../dist/web/input.js");

const mods = { shift: false, alt: false, ctrl: false, super: false };

function fakeTarget() {
  const calls = [];
  const contents = {
    sendInputEvent: (event) => calls.push(["sendInputEvent", event]),
    insertText: (text) => calls.push(["insertText", text]),
  };
  return {
    calls,
    target: {
      contents: () => contents,
      scale: () => 1,
      focus: () => {},
      cdp: async (method, params) => calls.push(["cdp", method, params]),
    },
  };
}

test("text without a key code is inserted into the focused frame through CDP", async () => {
  const { calls, target } = fakeTarget();
  new PageInput(target).key({ key: "unknown", kind: "press", text: "å", mods });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [["cdp", "Input.insertText", { text: "å" }]]);
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const typed = (calls) => calls.filter(([, event]) => event?.type === "char").map(([, event]) => event.keyCode);

test("input held until the page is ready reaches it in order once it is", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  const ready = deferred();
  input.holdUntil(ready.promise);
  for (const key of "abc") input.key({ key, kind: "press", text: key, mods });
  input.pointer({ kind: "down", button: "left", x: 10, y: 20, mods });
  await settle();
  assert.deepEqual(calls, []);
  ready.resolve();
  await settle();
  assert.deepEqual(typed(calls), ["a", "b", "c"]);
  assert.equal(calls.at(-1)[1].type, "mouseDown");
});

test("a hold added while input waits keeps that input waiting for it too", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  const committed = deferred();
  const rendered = deferred();
  input.holdUntil(committed.promise);
  input.key({ key: "a", kind: "press", text: "a", mods });
  committed.promise.then(() => input.holdUntil(rendered.promise));
  committed.resolve();
  await settle();
  input.key({ key: "b", kind: "press", text: "b", mods });
  await settle();
  assert.deepEqual(typed(calls), []);
  rendered.resolve();
  await settle();
  assert.deepEqual(typed(calls), ["a", "b"]);
});

test("input sent with nothing held reaches the page at once", () => {
  const { calls, target } = fakeTarget();
  new PageInput(target).key({ key: "a", kind: "press", text: "a", mods });
  assert.deepEqual(typed(calls), ["a"]);
});

test("a key the page never acknowledges does not hold back the input after it", async () => {
  const { calls, target } = fakeTarget();
  target.cdp = (method) => {
    calls.push(["cdp", method]);
    return new Promise(() => {});
  };
  const input = new PageInput(target);
  const ready = deferred();
  input.holdUntil(ready.promise);
  input.key({ key: "enter", kind: "release", mods });
  input.pointer({ kind: "down", button: "left", x: 10, y: 20, mods });
  ready.resolve();
  await settle();
  assert.deepEqual(
    calls.map(([kind, detail]) => (kind === "cdp" ? detail : detail.type)),
    ["Input.dispatchKeyEvent", "mouseDown"],
  );
});

function rejectable() {
  let reject;
  const promise = new Promise((_, fail) => (reject = fail));
  return { promise, reject };
}

test("input held behind a readiness probe that fails is delivered, and a later hold still holds", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  const committed = deferred();
  const probe = rejectable();
  input.holdUntil(committed.promise);
  input.holdUntil(probe.promise);
  input.key({ key: "a", kind: "press", text: "a", mods });
  committed.resolve();
  await settle();
  assert.deepEqual(typed(calls), []);
  probe.reject(new Error("document replaced"));
  await settle();
  assert.deepEqual(typed(calls), ["a"]);

  const rendered = deferred();
  input.holdUntil(rendered.promise);
  input.key({ key: "b", kind: "press", text: "b", mods });
  await settle();
  assert.deepEqual(typed(calls), ["a"]);
  rendered.resolve();
  await settle();
  assert.deepEqual(typed(calls), ["a", "b"]);
});

test("input sent after a failed probe with nothing queued goes straight through", async () => {
  const { calls, target } = fakeTarget();
  const input = new PageInput(target);
  input.holdUntil(Promise.reject(new Error("document replaced")));
  await settle();
  input.key({ key: "a", kind: "press", text: "a", mods });
  await settle();
  assert.deepEqual(typed(calls), ["a"]);
});
