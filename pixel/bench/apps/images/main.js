const { pixel, React, h, start, scrolled, cacheFile, png } = require("../shared.js");
const { Box, Image } = pixel;

const TILES = 120;
const TILE = 192;
const pan = process.env.BENCH_MODE === "pan";

const tiles = pan ? [] : Array.from({ length: TILES }, (_, i) => cacheFile(`tile-${i}.png`, () => png(TILE, TILE, (x, y) => [(x * 4 + i * 9) & 0xff, (y * 3 + i * 5) & 0xff, ((x ^ y) + i * 13) & 0xff])));
const big = pan ? cacheFile("big.png", () => png(1920, 5760, (x, y) => [(x >> 3) & 0xff, (y >> 4) & 0xff, ((x ^ y) >> 2) & 0xff])) : null;

function App({ ready }) {
  React.useEffect(ready, []);
  if (pan) return h(Box, { style: { width: "100%", height: "100%", flexDirection: "column", overflow: "scroll", background: "#000000" }, onScroll: scrolled }, h(Image, { src: big, style: { width: 1200, height: 3600, flexShrink: 0 } }));
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column", overflow: "scroll", background: "#0d1117" }, onScroll: scrolled },
    h(Box, { style: { flexShrink: 0, flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 8 } }, ...tiles.map((src, i) => h(Image, { key: i, src, style: { width: TILE, height: TILE, cornerRadius: 8 } }))),
  );
}

start(App);
