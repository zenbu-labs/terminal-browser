const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const { test } = require("node:test");

const page = new EventEmitter();
const created = [];
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") {
    return {
      app: { on: (event, handler) => event === "web-contents-created" && created.push(handler) },
      ipcMain: { handle() {}, on() {} },
      webContents: { getAllWebContents: () => [page] },
    };
  }
  return load.call(this, request, ...rest);
};

const { hasUserGesture } = require("../dist/extensions/engine/router.js");
const { USER_ACTIVATION_MS, hadRecentInput, listenForUserActivation } = require("../dist/extensions/engine/user-activation.js");

listenForUserActivation();

const extension = (gesture) => ({ id: "x", hadRecentUserGesture: () => gesture });
const frameCaller = (contents) => ({ kind: "frame", extension: extension(true), contents, frame: {} });

test("a frame acts for the user only after a click or key press in its page", () => {
  const quiet = new EventEmitter();
  for (const handler of created) handler({}, quiet);
  quiet.emit("input-event", {}, { type: "mouseMove" });
  quiet.emit("input-event", {}, { type: "mouseWheel" });
  assert.equal(hasUserGesture(frameCaller(quiet)), false);
  for (const type of ["mouseDown", "rawKeyDown", "gestureTap"]) {
    const contents = new EventEmitter();
    for (const handler of created) handler({}, contents);
    contents.emit("input-event", {}, { type });
    assert.equal(hasUserGesture(frameCaller(contents)), true, type);
  }
});

test("pages open before listening started are watched too", () => {
  page.emit("input-event", {}, { type: "mouseDown" });
  assert.equal(hadRecentInput(page), true);
});

test("the activation runs out after five seconds, like Chrome's transient activation", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const contents = new EventEmitter();
  for (const handler of created) handler({}, contents);
  contents.emit("input-event", {}, { type: "keyDown" });
  t.mock.timers.tick(USER_ACTIVATION_MS);
  assert.equal(hadRecentInput(contents), true);
  t.mock.timers.tick(1);
  assert.equal(hadRecentInput(contents), false);
});

test("a service worker needs a recent click on its own extension", () => {
  assert.equal(hasUserGesture({ kind: "worker", extension: extension(false) }), false);
  assert.equal(hasUserGesture({ kind: "worker", extension: extension(true) }), true);
});
