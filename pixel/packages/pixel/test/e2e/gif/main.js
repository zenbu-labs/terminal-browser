const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const React = require("react");
const { createRoot, Box, Image, Video } = require("../../../dist/index.js");

const h = React.createElement;
const PALETTE = [0xff, 0x00, 0xff, 0x00, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00];
const SIDE = 4;

function solidFrame(color) {
  const codes = [];
  for (let pixel = 0; pixel < SIDE * SIDE; pixel++) {
    if (pixel % 2 === 0) codes.push(4);
    codes.push(color);
  }
  codes.push(5);
  const bytes = [];
  let bits = 0;
  let held = 0;
  for (const code of codes) {
    held |= code << bits;
    bits += 3;
    while (bits >= 8) {
      bytes.push(held & 0xff);
      held >>= 8;
      bits -= 8;
    }
  }
  if (bits > 0) bytes.push(held);
  return [0x21, 0xf9, 4, 0, 40, 0, 0, 0, 0x2c, 0, 0, 0, 0, SIDE, 0, SIDE, 0, 0, 2, bytes.length, ...bytes, 0];
}

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pixel-e2e-gif-")), "colors.gif");
fs.writeFileSync(file, Buffer.from([...Buffer.from("GIF89a"), SIDE, 0, SIDE, 0, 0x81, 0, 0, ...PALETTE, ...solidFrame(0), ...solidFrame(1), ...solidFrame(2), 0x3b]));

const video = React.createRef();
const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") root.stop();
    else if (event.key === "s") video.current?.step(1);
    else if (event.key === "b") video.current?.step(-1);
    return true;
  },
});

function App() {
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => root.setTitle(`video:${ready ? "ready" : "loading"}`));
  return h(
    Box,
    { style: { width: "100%", height: "100%", background: "#000000" } },
    h(Image, { src: file, style: { width: "50%", height: "100%" } }),
    h(Video, { ref: video, src: file, fit: "fill", onReady: () => setReady(true), style: { width: "50%", height: "100%" } }),
  );
}

root.render(h(App));
