const React = require("react");
const { createRoot, Box, Text, shader, useRect } = require("../../../dist/index.js");

const h = React.createElement;
const WORD = "git add --all";
const WHITE = "#ffffff";
const STEPS = { 0: 0, 1: 500, e: 1000 };

const burst = shader(`pxs 1
block = 2
dur = 1000
blocks {
  let k = clamp(t / 1000, 0, 1)
  pos = if k >= 1 { home } else { snap(mix(snap(cell(0), block), home, k), block) }
  tint = #ff0000
  solid = 1
}`);
const recolour = shader("pxs 1\nblocks { tint = #00ff00 }");
const splash = shader("pxs 1\nemit 1 { pos = vec2(-60, -60) side = 400 color = #ffff00 }");
const shift = shader("pxs 1\nblocks { pos = home + vec2(24, 0) }");
const live = shader("pxs 1\ndur = 300\nblocks { tint = #ff00ff }");
const behind = shader("pxs 1\nblocks { tint = if src.b > 0.9 && src.r < 0.2 { #00ff00 } else { src } }");
const zoom = shader("pxs 1\nparam k = 2\nlet c = size / 2\nblocks { tint = sample(c + (home - c) / k) }");
const stripes = shader("pxs 1\nblocks {\n  let w = home + origin\n  tint = if mod(w.x + w.y, 40) < 6 { #ff0000 } else { #00000000 }\n}");
const pop = shader("pxs 1\nparam k = 1.3\nlet c = size / 2\nblocks {\n  let s = smooth(c + (home - c) / k)\n  tint = s\n  solid = 1\n  alpha = s.a\n}");
const COPIED = "copy me";
const BIG = "The quick brown fox jumps over the lazy dog while the engine keeps every frame of the copy effect smooth. ".repeat(Number(process.env.BIG_REPEAT ?? 10));
const HIGHLIGHT = "#2d4f8a";
const sweep = `let p = t / 1000
let k = 1 + 0.06 * sin(p * pi)
let front = p * (size.x + size.y * 0.8 + 60) - 30`;
const bigCopies = {
  picture: shader(`pxs 1
dur = 1000
${sweep}
scale = vec2(k, k)
band = vec2(front - 21, front)
across = vec2(1, 0.8)
blocks {
  tint = if src.b > 0.5 && src.r < 0.3 { #4f8cff } else { src }
  solid = 1
  alpha = src.a
}`),
  gather: shader(`pxs 1
dur = 1000
${sweep}
let c = size / 2
blocks {
  let s = smooth(c + (home - c) / k)
  let d = front - (home.x + home.y * 0.8)
  tint = if d >= 0 && d < 21 && s.b > 0.5 && s.r < 0.3 { #4f8cff } else { s }
  solid = 1
  alpha = s.a
}`),
};

const BLUE = "#0000ff";

let bad = "none";
try {
  shader("pxs 1\n\nblocks {\n  tint = 3\n}");
} catch (error) {
  bad = `${error.line}:${error.column}:${error.kind}`;
}

let ends = 0;
let step = "0";
const rects = {};

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return false;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "f") {
      frames = root.framesPresented();
      title();
      return true;
    }
    if (event.key === "b") {
      showBig();
      return true;
    }
    if ((event.key === "g" || event.key === "o") && big) {
      big(event.key === "g" ? "picture" : "gather");
      return true;
    }
    if (event.key in STEPS || event.key === "r" || event.key === "w") {
      press(event.key);
      return true;
    }
    return false;
  },
});

let press = () => {};

const rectText = (rect) => (rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(",") : "?");

let frames = 0;
let shownTitle = "";

function title() {
  const placed = Object.entries(rects).map(([name, rect]) => `${name}:${rectText(rect)}`).join(" ");
  const next = `t:${STEPS[step] ?? "live"} ends:${ends} frames:${frames} bad:${bad} ${placed}`;
  if (next === shownTitle) return;
  shownTitle = next;
  root.setTitle(next);
}

function Measured({ name, style, children, ...props }) {
  const ref = React.useRef(null);
  rects[name] = useRect(ref);
  React.useEffect(() => title());
  return h(Box, { ref, style, ...props }, children);
}

const line = (text, spans) => h(Text, { style: { color: WHITE, fontSize: 24, wrap: false }, spans }, text);

function App() {
  const [at, setAt] = React.useState("0");
  const [run, setRun] = React.useState(0);
  const [later, setLater] = React.useState(0);
  press = (key) => {
    if (key === "r") setRun((n) => n + 1);
    else if (key === "w") setTimeout(() => setLater((n) => n + 1), 300);
    else setAt(key);
    if (key in STEPS) step = key;
  };
  React.useEffect(() => title());
  const time = STEPS[at];
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column", gap: 16, padding: 16, background: "#000000" } },
    h(Measured, { name: "burst" }, line(WORD, [{ start: 0, end: WORD.length, color: WHITE, shader: { program: burst, id: "burst", time } }])),
    h(Measured, { name: "plain" }, line(WORD, [{ start: 0, end: WORD.length, color: WHITE }])),
    h(Measured, { name: "green" }, line(WORD, [{ start: 0, end: WORD.length, color: WHITE, shader: { program: recolour, id: "recolour", time: 0 } }])),
    h(
      Box,
      { style: { flexDirection: "row", gap: 48 } },
      h(Measured, { name: "clip", style: { width: 120, height: 40, overflow: "hidden", background: "#202020" } }, line("clip", [{ start: 0, end: 4, color: WHITE, shader: { program: splash, id: "splash", time: 0 } }])),
      h(Measured, { name: "card", style: { width: 48, height: 24, background: "#00aa00" }, shader: { program: shift, id: "shift", time: 0 } }),
    ),
    h(
      Box,
      { style: { flexDirection: "row", gap: 32 } },
      h(Measured, { name: "backed" }, line(COPIED, [{ start: 0, end: COPIED.length, color: WHITE, background: BLUE }])),
      h(Measured, { name: "behind" }, line(COPIED, [{ start: 0, end: COPIED.length, color: WHITE, background: BLUE, shader: { program: behind, id: "behind", time: 0, source: "cells" } }])),
      h(Measured, { name: "pop" }, line(COPIED, [{ start: 0, end: COPIED.length, color: WHITE, background: BLUE, shader: { program: pop, id: "pop", time: 0, source: "cells", overflow: "visible", margin: 16 } }])),
      h(Measured, { name: "zoom" }, line(COPIED, [{ start: 0, end: COPIED.length, color: WHITE, background: BLUE, shader: { program: zoom, id: "zoom", time: 0, source: "cells" } }])),
    ),
    h(
      Box,
      { style: { flexDirection: "row", gap: 37 } },
      h(Measured, { name: "stripeA" }, line(COPIED, [{ start: 0, end: COPIED.length, color: WHITE, background: BLUE, shader: { program: stripes, id: "stripes", time: 0, source: "cells" } }])),
      h(Measured, { name: "stripeB", style: { margin: { top: 11 } } }, line(COPIED, [{ start: 0, end: COPIED.length, color: WHITE, background: BLUE, shader: { program: stripes, id: "stripes", time: 0, source: "cells" } }])),
    ),
    h(Text, {
      style: { color: WHITE, fontSize: 24 },
      spans: [{ start: 0, end: 5, color: WHITE, ...(later > 0 && { shader: { program: live, id: `later-${later}` } }) }],
      onShaderEnd: () => {
        ends++;
        title();
      },
    }, "later"),
    h(
      Measured,
      { name: "live" },
      run > 0 && h(Text, { style: { color: WHITE, fontSize: 24 }, spans: [{ start: 0, end: 4, color: WHITE, shader: { program: live, id: `live-${run}` } }], onShaderEnd: () => {
        ends++;
        title();
      } }, "live"),
    ),
  );
}

if (process.env.BIG_HZ) root.setRender({ maxFps: Number(process.env.BIG_HZ) });

let big = null;

function BigCopy() {
  const [run, setRun] = React.useState(null);
  big = (kind) => {
    const n = (run?.n ?? 0) + 1;
    const started = { frames: root.framesPresented(), at: performance.now(), cpu: process.cpuUsage() };
    setRun({ kind, n, started });
  };
  const spans = [{ start: 0, end: BIG.length, color: WHITE, background: HIGHLIGHT, ...(run && { shader: { program: bigCopies[run.kind], id: `big-${run.n}`, source: "cells", overflow: "visible", margin: 24 } }) }];
  return h(
    Box,
    { style: { width: "100%", height: "100%", padding: 16, background: "#000000" } },
    h(Text, {
      style: { color: WHITE, fontSize: 28 },
      spans,
      onShaderEnd: () => {
        const { frames: before, at, cpu } = run.started;
        const ms = performance.now() - at;
        const used = process.cpuUsage(cpu);
        const presented = root.framesPresented() - before;
        root.setTitle(`big:${run.kind}#${run.n} frames:${presented} ms:${Math.round(ms)} fps:${(presented / (ms / 1000)).toFixed(1)} cpu:${Math.round(((used.user + used.system) / 1000 / ms) * 100)}`);
      },
    }, BIG),
  );
}

let showBig = () => {};

function Screen() {
  const [bigShown, setBigShown] = React.useState(false);
  showBig = () => setBigShown(true);
  React.useEffect(() => {
    if (bigShown) root.setTitle("big:ready");
  }, [bigShown]);
  return bigShown ? h(BigCopy) : h(App);
}

root.render(h(Screen));
