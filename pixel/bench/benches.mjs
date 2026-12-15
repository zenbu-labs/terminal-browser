import path from "node:path";

export const VIDEO = path.join(import.meta.dirname, "out/assets/video-1080p.mp4");
export const VIDEO_FPS = 30;
export const WINDOW_MS = 5_000;

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function every(ms, act, count = Infinity) {
  const until = Date.now() + WINDOW_MS;
  let next = Date.now();
  for (let done = 0; done < count && (count !== Infinity || Date.now() < until); done++) {
    await act();
    next += ms;
    await tick(Math.max(0, next - Date.now()));
  }
}

const hold = (ms = WINDOW_MS) => () => tick(ms);
const KEYS = 150;

async function point(term, x = 0.5) {
  const { width, height } = await term.info();
  return { x: Math.round(width * x), y: Math.round(height / 2) };
}

function scroll(lines = 3, flip = Infinity) {
  return async (term, note) => {
    const at = await point(term, 0.85);
    let step = 0;
    await every(16, async () => {
      note();
      await term.wheel(Math.floor(step++ / flip) % 2 ? -lines : lines, at);
    });
  };
}

function typing(text) {
  return async (term, note) => {
    let index = 0;
    await every(50, async () => {
      note();
      await term.type(text[index++ % text.length]);
    }, KEYS);
  };
}

async function panAndZoom(term, note) {
  const keys = ["right", "down", "=", "left", "up", "-"];
  let index = 0;
  await every(33, async () => {
    note();
    await term.press(keys[index++ % keys.length]);
  }, KEYS);
}

const SENTENCE = "the quick brown fox jumps over the lazy dog ";

export const BENCHES = [
  { name: "idle", app: "idle", kind: "idle", run: hold(10_000) },
  { name: "list", app: "list", kind: "scroll", run: scroll() },
  { name: "dashboard", app: "dashboard", kind: "animation", run: hold(), source: "updates" },
  { name: "text-scroll", app: "text", kind: "scroll", run: scroll() },
  { name: "text-typing", app: "text", env: { BENCH_MODE: "typing" }, kind: "input", run: typing(SENTENCE) },
  { name: "images-grid", app: "images", kind: "scroll", run: scroll(3, 40) },
  { name: "image-pan", app: "images", env: { BENCH_MODE: "pan" }, kind: "scroll", run: scroll(3, 40) },
  { name: "gifs-1", app: "media", env: { BENCH_GIFS: "1" }, kind: "animation", run: hold(), source: "fixed" },
  { name: "gifs-4", app: "media", env: { BENCH_GIFS: "4" }, kind: "animation", run: hold(), source: "fixed" },
  { name: "gifs-16", app: "media", env: { BENCH_GIFS: "16" }, kind: "animation", run: hold(), source: "fixed" },
  { name: "video", app: "media", env: { BENCH_VIDEO: VIDEO, BENCH_VIDEO_FPS: String(VIDEO_FPS) }, kind: "animation", run: hold(), source: "fixed", needs: VIDEO },
  { name: "canvas", app: "canvas", kind: "input", run: panAndZoom },
  { name: "shader-full", app: "shaders", kind: "animation", run: hold() },
  { name: "shader-small", app: "shaders", env: { BENCH_MODE: "small" }, kind: "animation", run: hold() },
  { name: "webview-animation", app: "webview", env: { BENCH_PAGE: "animation.html" }, kind: "animation", run: hold(), source: "pageFrames", web: true },
  { name: "webview-scroll", app: "webview", env: { BENCH_PAGE: "long.html" }, kind: "scroll", run: scroll(), source: "pageFrames", web: true },
  {
    name: "webview-typing",
    app: "webview",
    env: { BENCH_PAGE: "input.html" },
    kind: "input",
    async prepare(term) {
      await term.click(await point(term));
    },
    run: typing(SENTENCE),
    web: true,
  },
  { name: "inline-webviews", app: "inline-webviews", kind: "scroll", run: scroll(2), source: "pageFrames", web: true },
];
