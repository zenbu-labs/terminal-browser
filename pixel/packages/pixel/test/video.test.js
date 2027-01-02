const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");

const { createRoot, Video, useVideoInfo, useVideoState, useVideoTime } = require("../dist/core.js");

const h = React.createElement;
const INFO = { durationMs: 10000, width: 1920, height: 1080, frameRate: 30, hasAudio: false, rotation: 0 };

function fakeEngine() {
  const engine = {
    commands: [],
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
      engine.ops.push(...[JSON.parse(json)].flat());
    },
    updateSurface() {},
    removeSurface() {},
    surfaceStats: () => "{}",
    startSurfaceCapture: () => 0,
    stopSurfaceCapture: () => "{}",
    captureIndex: () => "{}",
    captureFrame: () => Buffer.alloc(0),
    releaseCapture() {},
    setKeyEventTypes() {},
    start(callback) {
      engine.send = (event) => callback(null, JSON.stringify(event));
    },
    stop() {},
    videoCommand(json) {
      engine.commands.push(JSON.parse(json));
    },
  };
  return engine;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function until(check) {
  for (let i = 0; i < 200 && !check(); i++) await settle();
  assert.ok(check(), "timed out");
}

function mount(element) {
  const engine = fakeEngine();
  const root = createRoot({ engine, onEngineExit() {} });
  root.render(element);
  return { engine, root };
}

function videoEvent(engine, video, event) {
  engine.send({ type: "video", video, ...event });
}

test("a <Video> opens its file on mount, sends its props, and closes on unmount", async () => {
  const { engine, root } = mount(
    h(Video, { src: "/clips/a.mp4", muted: true, loop: true, rate: 2, range: { startMs: 1000, endMs: 4000 } }),
  );
  await until(() => engine.commands.some((c) => c.op === "range"));
  const ops = engine.commands.map((c) => c.op);
  const open = engine.commands.find((c) => c.op === "open");
  assert.equal(open.path, "/clips/a.mp4");
  assert.equal(typeof open.surface, "number");
  assert.deepEqual(engine.commands.find((c) => c.op === "muted"), { op: "muted", muted: true, id: open.id });
  assert.deepEqual(engine.commands.find((c) => c.op === "loop"), { op: "loop", on: true, id: open.id });
  assert.deepEqual(engine.commands.find((c) => c.op === "rate"), { op: "rate", rate: 2, id: open.id });
  assert.deepEqual(engine.commands.find((c) => c.op === "range"), { op: "range", start: 1000, end: 4000, id: open.id });
  assert.ok(!ops.includes("close"));
  root.render(null);
  await until(() => engine.commands.at(-1)?.op === "close");
  assert.deepEqual(engine.commands.at(-1), { op: "close", id: open.id });
  root.stop();
});

test("hooks follow a ref attached after their first render, and a new playback when src changes", async () => {
  const ref = React.createRef();
  const seen = [];
  function Label() {
    const time = useVideoTime(ref);
    const state = useVideoState(ref);
    const info = useVideoInfo(ref);
    seen.push({ time, state, width: info?.width ?? null });
    return null;
  }
  function App({ show, src }) {
    return h(React.Fragment, null, h(Label), show ? h(Video, { ref, src }) : null);
  }
  const { engine, root } = mount(h(App, { show: false, src: "/clips/a.mp4" }));
  await settle();
  assert.deepEqual(seen.at(-1), { time: 0, state: "loading", width: null });

  root.render(h(App, { show: true, src: "/clips/a.mp4" }));
  await until(() => engine.commands.some((c) => c.op === "open"));
  const first = engine.commands.find((c) => c.op === "open").id;
  videoEvent(engine, first, { kind: "ready", info: INFO });
  videoEvent(engine, first, { kind: "state", state: "playing" });
  videoEvent(engine, first, { kind: "time", ms: 1250 });
  await settle();
  assert.deepEqual(seen.at(-1), { time: 1250, state: "playing", width: 1920 });

  root.render(h(App, { show: true, src: "/clips/b.mp4" }));
  await until(() => engine.commands.some((c) => c.op === "open" && c.path === "/clips/b.mp4"));
  assert.ok(engine.commands.some((c) => c.op === "close" && c.id === first));
  const second = engine.commands.filter((c) => c.op === "open").at(-1);
  assert.equal(second.path, "/clips/b.mp4");
  assert.notEqual(second.id, first);
  assert.deepEqual(seen.at(-1), { time: 0, state: "loading", width: null });
  videoEvent(engine, first, { kind: "time", ms: 9999 });
  videoEvent(engine, second.id, { kind: "time", ms: 300 });
  await settle();
  assert.equal(seen.at(-1).time, 300);

  root.render(h(App, { show: false, src: "/clips/b.mp4" }));
  await settle();
  assert.deepEqual(seen.at(-1), { time: 0, state: "loading", width: null });
  root.stop();
});

test("the frames follow the size of the box without being measured", async () => {
  const sizes = {
    fill: { width: "100%", height: "100%" },
    contain: { height: "100%", maxWidth: "100%", aspectRatio: 16 / 9 },
    cover: { height: "100%", minWidth: "100%", aspectRatio: 16 / 9 },
  };
  for (const [fit, size] of Object.entries(sizes)) {
    const { engine, root } = mount(h(Video, { src: "/clips/a.mp4", fit, style: { width: 320, height: 200 } }));
    await until(() => engine.commands.some((c) => c.op === "open"));
    const { id, surface } = engine.commands.find((c) => c.op === "open");
    videoEvent(engine, id, { kind: "ready", info: INFO });
    const frames = () => engine.ops.find((op) => JSON.stringify(op).includes(`"surface":${surface}`));
    await until(frames);
    const text = JSON.stringify(frames());
    for (const [key, value] of Object.entries(size)) assert.ok(text.includes(`"${key}":${JSON.stringify(value)}`), `${fit}: ${key} in ${text}`);
    root.stop();
  }
});

test("the ref's actions reach the engine, and seeks outside the range clamp to it", async () => {
  const ref = React.createRef();
  const times = [];
  const states = [];
  let ready = null;
  const { engine, root } = mount(
    h(Video, {
      ref,
      src: "/clips/a.mp4",
      range: { startMs: 2000, endMs: 5000 },
      onReady: (info) => (ready = info),
      onTime: (ms) => times.push(ms),
      onState: (state) => states.push(state),
    }),
  );
  await until(() => engine.commands.some((c) => c.op === "range"));
  const id = engine.commands.find((c) => c.op === "open").id;
  videoEvent(engine, id, { kind: "ready", info: INFO });
  videoEvent(engine, id, { kind: "state", state: "paused" });
  await settle();
  assert.deepEqual(ready, INFO);
  assert.deepEqual(states, ["paused"]);
  ref.current.play();
  ref.current.step(-1);
  ref.current.seek(500, { exact: true });
  ref.current.seek(9000);
  ref.current.scrub(100);
  const sent = engine.commands.slice(-5);
  assert.deepEqual(sent, [
    { op: "play", id },
    { op: "step", frames: -1, id },
    { op: "seek", ms: 2000, exact: true, id },
    { op: "seek", ms: 5000, exact: false, id },
    { op: "scrub", ms: 2000, id },
  ]);
  assert.equal(ref.current.timeMs, 2000);
  assert.deepEqual(times, [2000, 5000, 2000]);
  root.stop();
});
