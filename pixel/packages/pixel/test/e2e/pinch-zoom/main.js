const React = require("react");
const { createRoot, Box, Text } = require("../../../dist/index.js");

const h = React.createElement;
const ROWS = Array.from({ length: 40 }, (_, n) => `Row ${n + 1}: the quick brown fox`);

const root = createRoot({
  trackpadHelper: { join: process.env.TRACKPAD_SOCKET },
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") root.stop();
    return true;
  },
});

function List({ name, zoomable, onPick }) {
  const { cellHeight: ch, cellWidth: cw } = root.info;
  return h(
    Box,
    { style: { flexGrow: 1, flexBasis: 0, flexDirection: "column", border: { width: 1, color: "#565f89" }, pinchZoom: zoomable ? { max: 5 } : undefined } },
    h(
      Box,
      { style: { flexGrow: 1, flexBasis: 0, flexDirection: "column", overflow: "scroll", layout: "list", padding: cw } },
      ROWS.map((row, n) =>
        h(
          Box,
          { key: n, onClick: () => onPick(`${name} ${n + 1}`), style: { height: ch, flexShrink: 0, background: n % 2 ? "#24283b" : "#1a1b26", hoverBackground: "#3b4261" } },
          h(Text, { style: { color: "#c0caf5", wrap: false } }, `${name} ${row}`),
        ),
      ),
    ),
  );
}

function App() {
  const [picked, setPicked] = React.useState("nothing");
  const { cellHeight: ch, cellWidth: cw } = root.info;
  const [pinched, setPinched] = React.useState(1);
  const onWheel = (event) => event.mods.ctrl && setPinched((total) => total * (1 - event.deltaY / 100));
  React.useEffect(() => root.setTitle(`picked:${picked} pinched:${pinched.toFixed(1)}`));
  return h(
    Box,
    { onWheel, style: { width: "100%", height: "100%", flexDirection: "column", padding: cw, gap: ch / 2, background: "#16161e" } },
    h(Box, { style: { flexGrow: 1, flexBasis: 0, flexDirection: "row", gap: cw } }, h(List, { name: "zoomable", zoomable: true, onPick: setPicked }), h(List, { name: "plain", zoomable: false, onPick: setPicked })),
    h(Text, { style: { height: ch, flexShrink: 0, color: "#9ece6a" } }, `Picked ${picked}`),
  );
}

root.render(h(App));
