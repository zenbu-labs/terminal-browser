const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

function loadCreateRootWithFakeEngine(calls) {
  class FakeEngine {
    info() {
      return JSON.stringify({
        width: 400,
        height: 200,
        cellWidth: 10,
        cellHeight: 20,
        basePx: 16,
        kittyKeyboard: true,
        hosted: false,
        colors: { foreground: null, background: null, palette: [] },
      });
    }
    setKeyEventTypes() {}
    setFocusClick(enabled) {
      calls.push(`setFocusClick:${enabled}`);
    }
    setUnfocusedHover(enabled) {
      calls.push(`setUnfocusedHover:${enabled}`);
    }
    start() {
      calls.push("start");
    }
    applyOps() {}
    stop() {}
  }

  const dist = require("node:path").resolve(__dirname, "../dist") + "/";
  for (const key of Object.keys(require.cache)) if (key.startsWith(dist)) delete require.cache[key];
  const load = Module._load;
  Module._load = function (request, ...rest) {
    if (request === "electron") return {};
    if (request.endsWith("/pixel.node")) return { PixelEngine: FakeEngine, highlightCaptures: () => [] };
    return load.call(this, request, ...rest);
  };
  try {
    return require("../dist/react/index.js").createRoot;
  } finally {
    Module._load = load;
  }
}

test("an explicit focus click off reaches the engine before it starts", () => {
  const calls = [];
  const createRoot = loadCreateRootWithFakeEngine(calls);
  const root = createRoot({ focusClick: false, devtools: false });
  try {
    assert.deepEqual(calls, ["setFocusClick:false", "start"]);
  } finally {
    root.stop();
  }
});

test("focus click on reaches the engine before it starts", () => {
  const calls = [];
  const createRoot = loadCreateRootWithFakeEngine(calls);
  const root = createRoot({ focusClick: true, devtools: false });
  try {
    assert.deepEqual(calls, ["setFocusClick:true", "start"]);
  } finally {
    root.stop();
  }
});

test("an explicit unfocused hover setting reaches the engine before it starts", () => {
  const calls = [];
  const createRoot = loadCreateRootWithFakeEngine(calls);
  const root = createRoot({ unfocusedHover: true, devtools: false });
  try {
    assert.deepEqual(calls, ["setUnfocusedHover:true", "start"]);
  } finally {
    root.stop();
  }
});

test("without an unfocused hover setting the engine keeps following focus click", () => {
  const calls = [];
  const createRoot = loadCreateRootWithFakeEngine(calls);
  const root = createRoot({ devtools: false });
  try {
    assert.deepEqual(calls, ["start"]);
  } finally {
    root.stop();
  }
});
