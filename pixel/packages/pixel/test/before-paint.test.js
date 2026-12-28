const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createElement, useRef, useState } = require("react");

const { Box, Text, createRoot, useRect } = require("../dist/core.js");

function fakeEngine({ measures = true } = {}) {
  const engine = {
    calls: [],
    info: () => JSON.stringify({ colors: { foreground: null, background: null, palette: [] } }),
    applyOps(json) {
      engine.calls.push({ kind: "apply", ops: JSON.stringify(JSON.parse(json).ops) });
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
  if (measures) {
    engine.measure = (json, view, ids) => {
      engine.calls.push({ kind: "measure", ops: JSON.stringify(JSON.parse(json).ops) });
      const nodes = ids.map((id) => ({ id, x: 0, y: 0, w: 100, h: 10, vw: 100, vh: 10 }));
      const moved = JSON.stringify(nodes) !== engine.lastMeasured;
      engine.lastMeasured = JSON.stringify(nodes);
      return { layout: JSON.stringify({ type: "layout", nodes }), moved };
    };
  }
  return engine;
}

function Sized({ beforePaint }) {
  const box = useRef(null);
  const rect = useRect(box, { beforePaint });
  return createElement(Box, { ref: box }, createElement(Text, null, `width ${rect?.width ?? "unknown"}`));
}

function Opening({ show }) {
  const box = useRef(null);
  const rect = useRect(box, { beforePaint: true });
  const [open, setOpen] = useState(false);
  show.current = () => setOpen(true);
  return createElement(Box, null, createElement(Text, null, "ready"), open && createElement(Box, { ref: box }, createElement(Text, null, `opened at ${rect?.width ?? "unknown"}`)));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const measures = (engine) => engine.calls.filter((call) => call.kind === "measure");
const carrying = (engine, text) => engine.calls.findIndex((call) => call.ops.includes(text));

async function settleAfter(engine, ...texts) {
  const deadline = Date.now() + 10000;
  while (!texts.every((text) => carrying(engine, text) >= 0) && Date.now() < deadline) await settle();
  await settle();
}

test("a before-paint rect reaches the engine with the commit that mounts it, and the paint waits for it", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  root.render(createElement(Sized, { beforePaint: true }));
  await settleAfter(engine, "width 100");

  const mounted = carrying(engine, "width unknown");
  const measured = carrying(engine, "width 100");
  assert.equal(engine.calls[mounted].kind, "measure");
  assert.ok(measured > mounted);
  assert.equal(engine.calls.filter((call) => call.kind === "measure").length, 2);
  root.stop();
});

test("a plain rect never blocks on a measure", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  root.render(createElement(Sized, { beforePaint: false }));
  await settleAfter(engine, "width unknown");
  assert.equal(engine.calls.filter((call) => call.kind === "measure").length, 0);
  assert.equal(engine.calls[carrying(engine, "width unknown")].kind, "apply");
  root.stop();
});

test("an engine without measure falls back to asking for layout after the commit", async () => {
  const engine = fakeEngine({ measures: false });
  const root = createRoot({ engine });
  root.render(createElement(Sized, { beforePaint: true }));
  await settleAfter(engine, "width unknown", '"op":"queryLayout"');
  assert.ok(carrying(engine, "width unknown") >= 0);
  assert.ok(carrying(engine, '"op":"queryLayout"') >= 0);
  root.stop();
});

test("a target that mounts after its ref's hook is still measured before it paints", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  const show = { current: null };
  root.render(createElement(Opening, { show }));
  await settleAfter(engine, "ready");
  assert.equal(measures(engine).length, 0);

  root.flushSync(() => show.current());
  await settleAfter(engine, "opened at 100");
  assert.equal(engine.calls[carrying(engine, "opened at unknown")].kind, "measure");
  assert.equal(engine.calls[carrying(engine, "opened at 100")].kind, "measure");
  root.stop();
});

test("a key acknowledgment between the measure and React's next render leaves the paint held", async () => {
  const engine = fakeEngine();
  const show = { current: null };
  const root = createRoot({ engine, onKey: () => show.current() });
  root.render(createElement(Opening, { show }));
  await settleAfter(engine, "ready");

  engine.emit({ type: "key", view: 0, key: "o", kind: "press", mods: {}, token: 1 });
  await settleAfter(engine, '"op":"ackKey"', "opened at 100");
  const ack = carrying(engine, '"op":"ackKey"');
  assert.equal(engine.calls[ack].kind, "apply");
  assert.ok(!engine.calls[ack].ops.includes("releasePaint"));
  assert.equal(engine.calls[carrying(engine, "opened at unknown")].kind, "measure");
  assert.ok(carrying(engine, "opened at 100") > ack);
  assert.equal(engine.calls[carrying(engine, "opened at 100")].kind, "measure");
  root.stop();
});

test("a resize asks for the watched rects once, however many are mounted", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  root.render(createElement(Box, null, ...Array.from({ length: 5 }, (_, key) => createElement(Sized, { key, beforePaint: false }))));
  await settleAfter(engine, "width unknown", '"op":"queryLayout"');

  engine.calls.length = 0;
  engine.emit({ type: "resize", view: 0, width: 200, height: 100, basePx: 16, cellWidth: 8, cellHeight: 16 });
  await settleAfter(engine, '"op":"queryLayout"');
  const queries = engine.calls.flatMap((call) => JSON.parse(call.ops)).filter((op) => op.op === "queryLayout");
  assert.equal(queries.length, 1);
  assert.equal(queries[0].ids.length, 5);
  root.stop();
});
