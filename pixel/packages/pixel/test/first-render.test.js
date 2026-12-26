const assert = require("node:assert/strict");
const { test } = require("node:test");

const { untilRendered } = require("../dist/web/first-render.js");

test("untilRendered settles when the web contents is already destroyed", async () => {
  const contents = {
    isDestroyed: () => true,
    executeJavaScriptInIsolatedWorld() {
      throw new TypeError("Object has been destroyed");
    },
  };
  await untilRendered(contents);
});

test("untilRendered settles when the probe throws synchronously", async () => {
  const contents = {
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld() {
      throw new TypeError("Object has been destroyed");
    },
  };
  await untilRendered(contents);
});

test("untilRendered settles when the probe resolves", async () => {
  const contents = {
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: () => Promise.resolve(),
  };
  await untilRendered(contents);
});
