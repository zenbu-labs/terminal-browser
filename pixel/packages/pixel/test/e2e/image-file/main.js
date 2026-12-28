const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const React = require("react");
const { createRoot, Box, Image, Path } = require("../../../dist/index.js");

const h = React.createElement;
const SIDE = 16;

function crc(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function solidPng(rgb) {
  const row = Buffer.from([0, ...Array.from({ length: SIDE }, () => rgb).flat()]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIDE, 0);
  header.writeUInt32BE(SIDE, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(Array.from({ length: SIDE }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-e2e-image-file-"));
const tiles = process.env.IMAGE_GRID ? Number(process.env.IMAGE_GRID) : 0;
const files = Array.from({ length: Math.max(1, tiles) }, (_, i) => path.join(dir, `shot-${i}.png`));
const file = files[files.length - 1];
for (const each of files) fs.writeFileSync(each, solidPng([255, 0, 0]));

let press = () => {};
const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") root.stop();
    else press(event.key);
    return true;
  },
});

const COLUMNS = 8;

const Shot = React.memo(function Shot() {
  if (!tiles) return h(Image, { src: file, style: { width: "50%", height: "100%" } });
  const tile = { width: `${100 / COLUMNS}%`, height: `${100 / Math.ceil(tiles / COLUMNS)}%` };
  return h(Box, { style: { width: "50%", height: "100%", flexDirection: "row", flexWrap: "wrap" } }, files.map((src) => h(Image, { key: src, src, style: tile })));
});

function Right() {
  const [state, setState] = React.useState("first");
  press = (key) => {
    if (key !== "r" && key !== "s") return;
    fs.writeFileSync(file, solidPng([0, 0, 255]));
    setState(key === "r" ? "remounted" : "sibling");
  };
  React.useEffect(() => root.setTitle(`image:${state}`));
  if (state === "remounted") return h(Image, { src: file, style: { width: "50%", height: "100%" } });
  return h(
    Box,
    { style: { width: "50%", height: "100%", alignItems: "center", justifyContent: "center" } },
    h(Path, { d: "M 0 12 L 24 12", viewBox: 24, stroke: { width: 24, color: state === "sibling" ? "#ffffff" : "#00ff00" }, style: { width: 120, height: 120 } }),
  );
}

function App() {
  return h(Box, { style: { width: "100%", height: "100%", flexDirection: "row", background: "#000000" } }, h(Shot), h(Right));
}

root.render(h(App));
