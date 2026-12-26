const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createElement, useLayoutEffect } = require("react");

const { Box, createRoot } = require("../dist/core.js");

function fakeEngine() {
  const engine = {
    ops: [],
    emit: null,
    info: () => JSON.stringify({ colors: { foreground: null, background: null, palette: [] } }),
    applyOps(json) {
      engine.ops.push(...(JSON.parse(json).ops ?? []));
    },
    setKeyEventTypes() {},
    start(callback) {
      engine.emit = (event) => callback(null, JSON.stringify(event));
    },
    stop() {},
    surfaceStats: () => "{}",
    removeSurface() {},
    updateSurface() {},
    startSurfaceCapture: () => 0,
    stopSurfaceCapture: () => "",
    captureIndex: () => "",
    captureFrame: () => Buffer.alloc(0),
    releaseCapture() {},
  };
  return engine;
}

async function until(done) {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
}

const key = (name) => ({ type: "key", view: 0, key: name, kind: "press", mods: {} });

function rig() {
  const engine = fakeEngine();
  const seen = [];
  let mounted = false;
  const root = createRoot({
    engine,
    onKey: (event) => seen.push(`${event.key} mounted:${mounted}`),
    onPaste: (event) => seen.push(`paste ${event.text} mounted:${mounted}`),
  });
  function App() {
    useLayoutEffect(() => {
      mounted = true;
    }, []);
    return createElement(Box);
  }
  return { engine, seen, root, render: () => root.render(createElement(App)) };
}

test("keys and pastes that arrive before the first render commits are handled after it, in order", { timeout: 10000 }, async () => {
  const { engine, seen, root, render } = rig();
  render();
  engine.emit(key("a"));
  engine.emit({ type: "paste", view: 0, text: "b" });
  engine.emit(key("c"));
  assert.deepEqual(seen, []);
  await until(() => seen.length === 3);
  engine.emit(key("d"));
  assert.deepEqual(seen, ["a mounted:true", "paste b mounted:true", "c mounted:true", "d mounted:true"]);
  root.stop();
});

test("keys reach an app that has not rendered anything yet", () => {
  const { engine, seen, root } = rig();
  engine.emit(key("q"));
  assert.deepEqual(seen, ["q mounted:false"]);
  root.stop();
});
