const { pixel, React, h, start, scrolled } = require("../shared.js");
const { Box, Text } = pixel;

const ROWS = 10_000;
const COLORS = ["#f85149", "#3fb950", "#58a6ff", "#d29922", "#bc8cff", "#39c5cf"];
const WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet"];

function Row({ index }) {
  const color = COLORS[index % COLORS.length];
  // fixme: placeholder copy
  const title = `${WORDS[index % WORDS.length]} ${WORDS[(index * 7) % WORDS.length]} ${index}`;
  return h(
    Box,
    { style: { height: 44, flexDirection: "row", alignItems: "center", gap: 10, padding: { left: 12, right: 12 }, background: index % 2 ? "#111821" : "#0d1117" } },
    h(Box, { style: { width: 24, height: 24, cornerRadius: 6, background: color } }),
    h(
      Box,
      { style: { flexDirection: "column", flexGrow: 1, flexBasis: 0 } },
      h(Text, { style: { color: "#e6edf3", wrap: false }, spans: [{ start: 0, end: title.length, bold: index % 5 === 0 }] }, title),
      // fixme: placeholder copy
      h(Text, { style: { color: "#7d8590", wrap: false } }, `row ${index} ▪ updated ${index % 60} minutes ago`),
    ),
    h(Box, { style: { padding: { left: 8, right: 8, top: 2, bottom: 2 }, cornerRadius: 10, background: "#21262d" } }, h(Text, { style: { color, wrap: false } }, `#${index % 97}`)),
  );
}

function App({ ready }) {
  React.useEffect(ready, []);
  const rows = [];
  for (let i = 0; i < ROWS; i++) rows.push(h(Row, { key: i, index: i }));
  return h(Box, { style: { width: "100%", height: "100%", flexDirection: "column", overflow: "scroll", layout: "list", background: "#0d1117" }, onScroll: scrolled }, ...rows);
}

start(App);
