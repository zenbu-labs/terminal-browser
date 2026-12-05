const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");

const { createRoot, Box, Input } = require("../dist/core.js");

const h = React.createElement;

function fakeEngine() {
  const engine = {
    ops: [],
    send: null,
    info: () =>
      JSON.stringify({
        width: 800,
        height: 600,
        cellWidth: 8,
        cellHeight: 16,
        basePx: 14,
        device: { name: "pixels", lattice: [1, 1], colors: "truecolor", pointer: "fine" },
        kittyKeyboard: false,
        hosted: false,
        colors: { foreground: null, background: null, palette: [] },
      }),
    applyOps(json) {
      engine.ops.push(...JSON.parse(json).ops);
    },
    updateSurface() {},
    removeSurface() {},
    surfaceStats: () => "{}",
    setKeyEventTypes() {},
    start(callback) {
      engine.send = (event) => callback(null, JSON.stringify(event));
    },
    stop() {},
  };
  return engine;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function until(check) {
  for (let i = 0; i < 200 && !check(); i++) await settle();
  assert.ok(check(), "timed out");
}

test("a Box sends its rects with parsed colors", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  root.render(h(Box, { rects: [{ x: 1, y: 2, w: 3, h: 4, color: "#ff0000" }] }));
  await until(() => engine.ops.some((op) => op.op === "create" && op.props?.rects));
  const created = engine.ops.find((op) => op.op === "create" && op.props?.rects);
  assert.deepEqual(created.props.rects, [{ x: 1, y: 2, w: 3, h: 4, color: [255, 0, 0, 255] }]);
  root.stop();
});

test("measureText asks the engine and resolves with the decoded mask; carets carry the selection", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  const input = React.createRef();
  const carets = [];
  root.render(h(Input, { ref: input, defaultValue: "gs", onCaret: (caret) => carets.push(caret) }));
  await until(() => input.current);
  const measured = input.current.measureText(0, 2);
  await until(() => engine.ops.some((op) => op.op === "measureText"));
  const op = engine.ops.find((op) => op.op === "measureText");
  assert.equal(op.start, 0);
  assert.equal(op.end, 2);
  const row = { start: 0, end: 2, y: 10, height: 20, baseline: 25, chars: [{ start: 0, end: 1, x: 4, width: 8 }, { start: 1, end: 2, x: 12, width: 8 }], mask: { x: 0, y: 8, width: 3, height: 1, alpha: Buffer.from([0, 128, 255]).toString("base64") } };
  engine.send({ type: "textRange", request: op.request, range: { node: { x: 0, y: 0, width: 100, height: 20 }, visible: null, rows: [row] } });
  const range = await measured;
  assert.deepEqual([...range.rows[0].mask.alpha], [0, 128, 255]);
  assert.equal(range.rows[0].chars[1].x, 12);

  const created = engine.ops.find((op) => op.op === "create" && op.props?.input);
  engine.send({ type: "caret", node: created.id, cursor: 2, caret: { x: 0, y: 0, w: 1, h: 1 }, selection: { start: 0, end: 2 } });
  await until(() => carets.length);
  assert.deepEqual(carets[0].selection, { start: 0, end: 2 });
  root.stop();
});
