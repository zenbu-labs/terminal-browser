const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const React = require("react");
const { createRoot, Box, Image, encodeRecording, useRect } = require("../../../dist/index.js");

const h = React.createElement;
const FONT = path.join(__dirname, "../../../../../engine/assets/fonts/JetBrainsMono-Regular.ttf");
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-e2e-encode-"));
const MAGENTA = "#ff00ff";

const pen = (from, to) => ({ kind: "pen", color: MAGENTA, width: 6, points: [from, to] });

// A pasted image, cropped to its right half with a stroke across the middle: the job pixelcode sends for a marked up image.
const IMAGE_JOB = {
  sourceFile: path.join(__dirname, "quadrants.png"),
  fontFile: FONT,
  videoOut: path.join(OUT, "unused.mp4"),
  cropsDir: OUT,
  keyframesDir: OUT,
  durationMs: 1,
  markup: [{ atMs: 0, untilMs: 1, objects: [pen({ x: 32, y: 24 }, { x: 64, y: 24 })] }],
  crops: [{ tMs: 0, file: path.join(OUT, "image.png"), rect: { x: 32, y: 0, width: 32, height: 48 } }],
  region: null,
  stage: "stills",
};

// A clip that is yellow for 500 ms then cyan, grabbed at 700 ms with a stroke that is only on screen from 600 to 800 ms.
const VIDEO_JOB = {
  sourceFile: path.join(__dirname, "steps.mp4"),
  fontFile: FONT,
  videoOut: path.join(OUT, "video.mp4"),
  cropsDir: OUT,
  keyframesDir: OUT,
  durationMs: 1000,
  markup: [
    { atMs: 600, untilMs: 800, objects: [pen({ x: 0, y: 36 }, { x: 64, y: 36 })] },
    { atMs: 0, untilMs: 600, objects: [pen({ x: 0, y: 12 }, { x: 64, y: 12 })] },
  ],
  crops: [{ tMs: 700, file: path.join(OUT, "frame.png"), rect: { x: 0, y: 0, width: 64, height: 48 } }],
  stage: "stills",
};

const root = createRoot({
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") {
      root.stop();
      fs.rmSync(OUT, { recursive: true, force: true });
      return true;
    }
  },
});

async function encode(job) {
  try {
    await encodeRecording(JSON.stringify(job));
    return { file: job.crops[0].file };
  } catch (error) {
    return { error: String(error?.message ?? error).replace(/\s+/g, " ") };
  }
}

const rectText = (rect) => (rect ? [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(",") : "?");

function Result({ result, width, height, rectRef }) {
  return h(Box, { ref: rectRef, style: { width, height, background: "#202020" } }, result?.file && h(Image, { src: result.file, style: { width: "100%", height: "100%" } }));
}

function App() {
  const [image, setImage] = React.useState(null);
  const [video, setVideo] = React.useState(null);
  const imageRef = React.useRef(null);
  const videoRef = React.useRef(null);
  const imageRect = useRect(imageRef);
  const videoRect = useRect(videoRef);

  React.useEffect(() => {
    encode(IMAGE_JOB).then(setImage);
    encode(VIDEO_JOB).then(setVideo);
  }, []);

  const status = (result) => (!result ? "pending" : result.error ? `error ${result.error}` : "ok");
  React.useEffect(() => root.setTitle(`image:${status(image)} video:${status(video)} at:${rectText(imageRect)} vat:${rectText(videoRect)}`));

  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "row", gap: 32, padding: 16, background: "#000000" } },
    h(Result, { result: image, width: 128, height: 192, rectRef: imageRef }),
    h(Result, { result: video, width: 128, height: 96, rectRef: videoRef }),
  );
}

root.render(h(App));
