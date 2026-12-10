const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Activity, createElement, useEffect, useState } = require("react");

const { Box, Text, createRoot, useTerminalVisible } = require("../dist/core.js");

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

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function until(check) {
  for (let i = 0; i < 400 && !check(); i++) await settle();
  assert.ok(check(), "timed out");
}

test("an Activity hidden with the terminal hides its nodes and pauses its effects, while its own state updates still render at low priority", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  const seen = { effects: [], setText: null };
  function Inner() {
    const [text, setText] = useState("first");
    seen.setText = setText;
    useEffect(() => {
      seen.effects.push("mount");
      return () => seen.effects.push("unmount");
    }, []);
    return createElement(Box, { id: "inner" }, createElement(Text, null, text));
  }
  function App() {
    const visible = useTerminalVisible();
    return createElement(Activity, { mode: visible ? "visible" : "hidden" }, createElement(Inner));
  }
  root.flushSync(() => root.render(createElement(App)));
  await until(() => seen.effects.length === 1);
  const inner = engine.ops.find((op) => op.op === "create" && op.props.key === "inner");
  assert.deepEqual(seen.effects, ["mount"]);

  engine.ops.length = 0;
  engine.emit({ type: "visible", view: 0, visible: false });
  await until(() => seen.effects.length === 2);
  assert.ok(engine.ops.some((op) => op.op === "update" && op.id === inner.id && op.props.hidden === true));
  assert.deepEqual(seen.effects, ["mount", "unmount"]);

  engine.ops.length = 0;
  seen.setText("second");
  await until(() => engine.ops.some((op) => op.op === "update"));
  const whileHidden = engine.ops.filter((op) => op.op === "update").map((op) => op.props.text);
  assert.deepEqual(whileHidden, ["second"]);

  engine.ops.length = 0;
  engine.emit({ type: "visible", view: 0, visible: true });
  await until(() => seen.effects.length === 3);
  assert.ok(engine.ops.some((op) => op.op === "update" && op.id === inner.id && op.props.hidden === false));
  assert.deepEqual(seen.effects, ["mount", "unmount", "mount"]);
  root.stop();
});
