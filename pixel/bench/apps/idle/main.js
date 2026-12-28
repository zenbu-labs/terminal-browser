const { pixel, React, h, start } = require("../shared.js");
const { Box, Text } = pixel;

function App({ ready }) {
  React.useEffect(ready, []);
  const lines = [];
  // fixme: placeholder copy
  for (let i = 0; i < 24; i++) lines.push(h(Text, { key: i, style: { color: i % 3 ? "#9aa4b2" : "#e6edf3" } }, `line ${i + 1} ▪ nothing on this screen changes`));
  return h(Box, { style: { width: "100%", height: "100%", padding: 16, gap: 6, flexDirection: "column", background: "#0d1117" } }, ...lines);
}

start(App);
