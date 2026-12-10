const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createElement, useEffect, useRef, useState } = require("react");

const { Box, Input, createRoot } = require("../dist/core.js");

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

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a click is acknowledged only after the field its handler opens is created and focused", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  function Field() {
    const input = useRef(null);
    useEffect(() => input.current?.focus(), []);
    return createElement(Input, { ref: input, id: "field", autoFocus: true });
  }
  function App() {
    const [open, setOpen] = useState(false);
    return createElement(Box, { id: "button", onClick: () => setOpen(true) }, open ? createElement(Field) : null);
  }
  root.flushSync(() => root.render(createElement(App)));
  await settle();
  const button = engine.ops.find((op) => op.op === "create" && op.props.key === "button");
  engine.ops.length = 0;

  engine.emit({ type: "click", view: 0, targets: [button.id], x: 1, y: 1, token: 7 });
  const ack = engine.ops.findIndex((op) => op.op === "ackKey" && op.token === 7);
  const created = engine.ops.findIndex((op) => op.op === "create" && op.props.key === "field");
  const field = engine.ops[created];
  const focused = engine.ops.findIndex((op) => op.op === "focus" && op.id === field?.id);
  assert.ok(ack !== -1, "the click is acknowledged");
  assert.ok(created !== -1 && created < ack, "the field is created before the ack");
  assert.ok(focused !== -1 && focused < ack, "the field is focused before the ack");
  root.stop();
});
