const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createElement, useState } = require("react");

const { Box, Input, Text, createRoot } = require("../dist/core.js");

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

const FRUITS = ["apple", "banana", "kiwi"];
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function Search() {
  const [query, setQuery] = useState("");
  return createElement(
    Box,
    null,
    query === "" ? createElement(Box, { id: "placeholder" }, createElement(Text, null, "Search")) : null,
    createElement(Input, { id: "query", autoFocus: true, onChange: (text) => setQuery(text) }),
    ...FRUITS.filter((fruit) => fruit.includes(query)).map((fruit) => createElement(Box, { key: fruit, id: fruit })),
  );
}

test("state set in onChange reaches the engine before the change is acked, so it paints with the typed text", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  root.flushSync(() => root.render(createElement(Search)));
  await settle();
  const idOf = (key) => engine.ops.find((op) => op.op === "create" && op.props.key === key).id;
  const [query, placeholder, apple, banana] = ["query", "placeholder", "apple", "banana"].map(idOf);
  engine.ops.length = 0;

  engine.emit({ type: "change", view: 0, node: query, text: "ki", cursor: 2, source: "type", change: 1, token: 9 });
  const ack = engine.ops.findIndex((op) => op.op === "ackChange" && op.token === 9);
  const removed = (id) => engine.ops.findIndex((op) => op.op === "remove" && op.id === id);
  assert.ok(ack !== -1, "the change is acknowledged while its event is handled");
  for (const [what, id] of [["placeholder", placeholder], ["apple row", apple], ["banana row", banana]]) {
    const at = removed(id);
    assert.ok(at !== -1 && at < ack, `the ${what} is removed before the ack`);
  }
  root.stop();
});

test("a change is still acknowledged when its onChange throws", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine });
  root.flushSync(() =>
    root.render(
      createElement(Input, {
        id: "query",
        onChange: () => {
          throw new Error("boom");
        },
      }),
    ),
  );
  await settle();
  const query = engine.ops.find((op) => op.op === "create" && op.props.key === "query").id;
  engine.ops.length = 0;

  assert.throws(() => engine.emit({ type: "change", view: 0, node: query, text: "x", token: 4 }));
  assert.ok(engine.ops.some((op) => op.op === "ackChange" && op.token === 4));
  root.stop();
});
