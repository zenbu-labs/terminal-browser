const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");

require("../dist/react/node-binding.js");
const { createRoot, Box, Text, Markdown, MARKDOWN_LAYOUT } = require("../dist/core.js");

const h = React.createElement;
const THEME = { fg: "#ffffff", muted: "#888888", link: "#5555ff", inlineCode: "#ffcc00", codeBg: "#222222", separator: "#444444", syntax: {} };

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

const created = (engine) => engine.ops.filter((op) => op.op === "create");
const texts = (engine) => created(engine).flatMap((op) => (typeof op.props.text === "string" ? [op.props.text] : []));

test("layout overrides the default sizes and keeps the rest", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  root.render(h(Markdown, { text: "first\n\n- item", theme: THEME, rem: 10, layout: { blockGap: 1.2, markerWidth: 2 } }));
  await until(() => texts(engine).includes("item"));
  const styles = created(engine).map((op) => op.props.style);
  assert.ok(styles.some((style) => style.height === 12));
  assert.ok(styles.some((style) => style.minWidth === 20));
  assert.ok(styles.some((style) => style.margin?.left === 0));
  assert.equal(MARKDOWN_LAYOUT.blockGap, 0.55);
  root.stop();
});

test("listGap spaces the items of a list and blockGap the other blocks", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  root.render(h(Markdown, { text: "first\n\n- one\n- two\n- three\n\nlast", theme: THEME, rem: 10, layout: { blockGap: 1, listGap: 0.3 } }));
  await until(() => texts(engine).includes("last"));
  const gaps = created(engine).flatMap((op) => (op.props.style?.height != null && op.props.style.flexShrink === 0 ? [op.props.style.height] : []));
  assert.deepEqual(gaps, [10, 3, 3, 10]);
  assert.equal(MARKDOWN_LAYOUT.listGap, MARKDOWN_LAYOUT.blockGap);
  root.stop();
});

test("marker draws the list item markers", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  root.render(h(Markdown, { text: "- one\n- two\n\n1. three", theme: THEME, rem: 10, marker: (block) => (block.ordinal != null ? `${block.ordinal})` : "▪") }));
  await until(() => texts(engine).includes("three"));
  const markers = texts(engine).filter((text) => !["one", "two", "three"].includes(text));
  assert.deepEqual(markers.sort(), ["1)", "▪", "▪"]);
  root.stop();
});

test("renderBlock replaces or wraps a block, and undefined keeps the default", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  const seen = [];
  const renderBlock = (block, index, draw) => {
    seen.push([block.kind, index]);
    if (block.text === "swap") return h(Text, {}, "swapped");
    if (block.text === "wrap") return h(Box, { id: "wrapper" }, draw(), h(Text, {}, "after"));
    return undefined;
  };
  root.render(h(Markdown, { text: "swap\n\nwrap\n\n- keep", theme: THEME, rem: 10, renderBlock }));
  await until(() => texts(engine).includes("keep"));
  const drawn = texts(engine);
  assert.ok(drawn.includes("swapped"));
  assert.ok(!drawn.includes("swap"));
  assert.ok(drawn.includes("wrap") && drawn.includes("after"));
  assert.ok(drawn.includes("•"), "a list item keeps its marker around the default body");
  assert.deepEqual(seen.slice(0, 3), [["paragraph", 0], ["paragraph", 1], ["paragraph", 2]]);
  root.stop();
});

test("a layout value left undefined keeps its default", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  root.render(h(Markdown, { text: "# Title", theme: THEME, rem: 10, layout: { headingScale: undefined, blockGap: undefined } }));
  await until(() => texts(engine).includes("Title"));
  assert.ok(created(engine).some((op) => op.props.style.fontSize === 17));
  root.stop();
});

test("renderBlock can return plain text", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  root.render(h(Markdown, { id: "doc", text: "# Title", theme: THEME, rem: 10, renderBlock: (block) => block.text.toUpperCase() }));
  await until(() => texts(engine).includes("TITLE"));
  assert.equal(created(engine).find((op) => op.props.text === "TITLE").props.key, "doc:0");
  root.stop();
});

test("renderBlock sees a block's new source range after earlier text grows", async () => {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  const starts = [];
  const renderBlock = (block) => {
    if (block.text === "second") starts.push(block.sourceStart);
    return undefined;
  };
  root.render(h(Markdown, { text: "first\n\nsecond", theme: THEME, rem: 10, renderBlock }));
  await until(() => starts.length === 1);
  root.render(h(Markdown, { text: "first longer\n\nsecond", theme: THEME, rem: 10, renderBlock }));
  await until(() => starts.length === 2);
  assert.deepEqual(starts, [7, 14]);
  root.stop();
});
