const React = require("react");
const { createRoot, Box, Input, Text } = require("../../../dist/index.js");

const h = React.createElement;

const root = createRoot({
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") root.stop();
  },
});

function App() {
  const { cellHeight: ch, cellWidth: cw } = root.info;
  const [offset, setOffset] = React.useState(0);
  const [past, setPast] = React.useState(0);
  const onScroll = (event) => {
    setOffset(event.offset);
    if (event.offset > event.max) setPast((count) => count + 1);
  };
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column", padding: 2 * cw, gap: ch, background: "#16161e" } },
    h(Text, { style: { color: "#9ece6a" } }, `Scrolls past the end: ${past}`),
    h(
      Box,
      { style: { flexDirection: "column", flexShrink: 0 } },
      h(
        Box,
        { onScroll, style: { flexDirection: "column", flexShrink: 0, maxHeight: 10 * ch, overflow: "scroll", background: "#24283b" } },
        h(Input, { autoFocus: true, defaultValue: "first row\nsecond row\n", style: { wrap: true, color: "#c0caf5" } }),
      ),
      h(Box, { style: { position: "absolute", inset: { left: 30 * cw, top: 2 * ch - offset }, width: 24 * cw, height: ch, background: "#f7768e" } }, h(Text, { style: { color: "#16161e" } }, "Beside the third row")),
    ),
  );
}

root.render(h(App));
