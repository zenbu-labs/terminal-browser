const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createElement, useEffect, useRef, useState } = require("react");

const { Box, createRoot, useRect, useStatusSupported, useTerminalVisible } = require("../dist/core.js");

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

function mount() {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  const seen = { visible: [], bump: null };
  function App() {
    const box = useRef(null);
    useRect(box);
    const [count, setCount] = useState(0);
    seen.bump = () => setCount((value) => value + 1);
    const visible = useTerminalVisible();
    useEffect(() => {
      seen.visible.push(visible);
    }, [visible]);
    return createElement(Box, { ref: box, style: { width: 10 + count, height: 10 } });
  }
  root.flushSync(() => root.render(createElement(App)));
  return { engine, root, seen };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const layoutQueries = (engine) => engine.ops.filter((op) => op.op === "queryLayout").length;

test("hiding one root leaves another root visible and still measuring layout", async () => {
  const a = mount();
  const b = mount();
  await settle();

  a.engine.emit({ type: "visible", view: 0, visible: false });
  await settle();
  assert.equal(a.root.visible(), false);
  assert.equal(b.root.visible(), true);
  assert.deepEqual(a.seen.visible, [true, false]);
  assert.deepEqual(b.seen.visible, [true]);

  const aBefore = layoutQueries(a.engine);
  const bBefore = layoutQueries(b.engine);
  a.root.flushSync(() => a.seen.bump());
  b.root.flushSync(() => b.seen.bump());
  await settle();
  assert.equal(layoutQueries(a.engine), aBefore);
  assert.ok(layoutQueries(b.engine) > bBefore);

  a.engine.emit({ type: "visible", view: 0, visible: true });
  await settle();
  assert.ok(layoutQueries(a.engine) > aBefore);
  assert.deepEqual(a.seen.visible, [true, false, true]);
  a.root.stop();
  b.root.stop();
});

test("a root learns that its terminal supports status reports when the answer arrives", async () => {
  const engine = fakeEngine();
  const other = createRoot({ engine: fakeEngine() });
  const root = createRoot({ engine });
  const rendered = [];
  let heard = 0;
  const stopListening = root.onStatusSupportedChange(() => heard++);
  function App() {
    rendered.push(useStatusSupported());
    return createElement(Box, {});
  }
  root.flushSync(() => root.render(createElement(App)));
  await settle();
  assert.equal(root.statusSupported(), false);

  engine.emit({ type: "statusSupported" });
  await settle();
  assert.equal(root.statusSupported(), true);
  assert.equal(other.statusSupported(), false);
  assert.equal(heard, 1);
  assert.deepEqual(rendered, [false, true]);

  stopListening();
  engine.emit({ type: "statusSupported" });
  assert.equal(heard, 1);
  root.stop();
  other.stop();
});
