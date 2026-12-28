const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");

require("../dist/react/node-binding.js");
const { createRoot, Box, Input, shader, ShaderError } = require("../dist/core.js");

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

const BURST = "pxs 1\nparam old = 0\nparam glow = #ffffff\nparam at = vec2(0, 0)\ndur = 300\nblocks { tint = glow }";

test("shader compiles once, reports its params, and throws a ShaderError with line and column", () => {
  const burst = shader(BURST);
  assert.equal(shader(BURST), burst);
  assert.deepEqual(burst.params, [{ name: "old", type: "num" }, { name: "glow", type: "color" }, { name: "at", type: "vec2" }]);
  assert.throws(() => shader("pxs 1\n\nblocks {\n  tint = 3\n}"), (e) => e instanceof ShaderError && e.line === 4 && e.column === 10 && e.kind === "TypeMismatch" && e.message.startsWith("4:10: "));
});

test("span and box shaders are sent with their params in order, and onShaderEnd gets the id", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  const burst = shader(BURST);
  const ended = [];
  root.render(
    h(Box, { shader: { program: burst, id: "box", time: 12 }, onShaderEnd: (id) => ended.push(["box", id]) },
      h(Input, {
        defaultValue: "git add --all",
        spans: [{ start: 0, end: 13, color: "#ffffff", shader: { program: burst, id: "burst-1", params: { glow: "#ff0000", old: 3, at: [1, 2] }, overflow: "visible" } }],
        onShaderEnd: (id) => ended.push(["input", id]),
      })),
  );
  await until(() => engine.ops.some((op) => op.op === "create" && op.props?.shaders));
  const input = engine.ops.find((op) => op.op === "create" && op.props?.shaders);
  assert.deepEqual(input.props.shaders, [{ start: 0, end: 13, id: "burst-1", program: burst.program, params: [3, [255, 0, 0, 255], [1, 2]], overflow: "visible" }]);
  const box = engine.ops.find((op) => op.op === "create" && op.props?.shader);
  assert.deepEqual(box.props.shader, { id: "box", program: burst.program, params: [null, null, null], time: 12 });
  engine.send({ type: "shaderEnd", node: input.id, shader: "burst-1" });
  engine.send({ type: "shaderEnd", node: box.id, shader: "box" });
  await until(() => ended.length === 2);
  assert.deepEqual(ended, [["input", "burst-1"], ["box", "box"]]);
  root.stop();
});

test("params that the program does not have, or of the wrong type, are a TypeError", () => {
  const { serializeShader } = require("../dist/react/shader.js");
  const burst = shader(BURST);
  assert.throws(() => serializeShader({ program: burst, id: "x", params: { nope: 1 } }), TypeError);
  assert.throws(() => serializeShader({ program: burst, id: "x", params: { old: "3" } }), TypeError);
  assert.throws(() => serializeShader({ program: burst, id: "x", params: { at: [1] } }), TypeError);
});

test("carets and changes carry the selection", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  const carets = [];
  root.render(h(Input, { defaultValue: "gs", onCaret: (caret) => carets.push(caret) }));
  await until(() => engine.ops.some((op) => op.op === "create" && op.props?.input));
  const created = engine.ops.find((op) => op.op === "create" && op.props?.input);
  engine.send({ type: "caret", node: created.id, cursor: 2, caret: { x: 0, y: 0, w: 1, h: 1 }, selection: { start: 0, end: 2 } });
  await until(() => carets.length);
  assert.deepEqual(carets[0].selection, { start: 0, end: 2 });
  root.stop();
});

const { Markdown } = require("../dist/core.js");

const THEME = { fg: "#ffffff", muted: "#888888", link: "#5555ff", inlineCode: "#ffcc00", codeBg: "#222222", separator: "#444444", syntax: {} };

function textNodes(engine) {
  return engine.ops.filter((op) => op.op === "create" && typeof op.props?.key === "string" && /:\d+$/.test(op.props.key));
}

test("a Markdown span shader can cover a range that runs across two blocks, keyed like selection parts", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  const glint = shader("pxs 1\nblocks { tint = sample(home) }");
  const use = { program: glint, id: "copy", source: "cells", overflow: "visible", margin: 12 };
  root.render(
    h(Markdown, {
      id: "answer",
      text: "Some **bold** words\n\nand the next block",
      theme: THEME,
      rem: 14,
      shaders: [
        { key: "answer:0", start: 5, end: 19, shader: use },
        { key: "answer:1", start: 0, end: 8, shader: use },
      ],
    }),
  );
  await until(() => textNodes(engine).length >= 2);
  const [first, second] = textNodes(engine);
  assert.equal(first.props.key, "answer:0");
  assert.equal(second.props.key, "answer:1");
  assert.deepEqual(first.props.shaders, [{ start: 5, end: 19, id: "copy", program: glint.program, params: [], overflow: "visible", source: "cells", margin: 12 }]);
  assert.deepEqual(second.props.shaders, [{ start: 0, end: 8, id: "copy", program: glint.program, params: [], overflow: "visible", source: "cells", margin: 12 }]);
  assert.ok(first.props.spans.every((span) => span.color != null), "a shader-only span adds no styling");
  assert.equal(first.props.spans.length, 1);
  root.stop();
});

test("two Markdown instances without ids still key their texts apart", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  root.render(h(Box, {}, h(Markdown, { text: "same words", theme: THEME, rem: 14 }), h(Markdown, { text: "same words", theme: THEME, rem: 14 })));
  await until(() => textNodes(engine).length >= 2);
  const keys = textNodes(engine).map((op) => op.props.key);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
  assert.ok(keys.every((key) => key.endsWith(":0")));
  root.stop();
});

test("onCopy reaches every listening container along the path, then the root option", async () => {
  const engine = fakeEngine();
  const seen = [];
  const root = createRoot({ engine, onEngineExit() {}, onCopy: (copy) => seen.push(["root", copy.text, copy.parts]) });
  root.render(h(Box, { id: "outer", onCopy: (copy) => seen.push(["outer", copy.text]) }, h(Box, { id: "inner", onCopy: (copy) => seen.push(["inner", copy.text]) })));
  await until(() => engine.ops.filter((op) => op.op === "create").length >= 2);
  const id = (key) => engine.ops.find((op) => op.op === "create" && op.props?.key === key).id;
  const parts = [{ key: "a", start: 0, end: 5, rects: [{ x: 10, y: 20, w: 40, h: 16 }] }];
  engine.send({ type: "copy", view: 0, targets: [id("inner"), id("outer")], text: "hello", parts });
  await until(() => seen.length === 3);
  assert.deepEqual(seen, [["inner", "hello"], ["outer", "hello"], ["root", "hello", parts]]);
  root.stop();
});
