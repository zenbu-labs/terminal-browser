const React = require("react");
const { createRoot, Box, Text } = require("../../../dist/index.js");

const h = React.createElement;

let setEscapes = null;

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "escape") setEscapes?.((n) => n + 1);
    return true;
  },
});

function App() {
  const [escapes, set] = React.useState(0);
  const [clicks, setClicks] = React.useState(0);
  setEscapes = set;
  const { cellHeight: ch } = root.info;
  const click = () => setClicks((n) => n + 1);
  React.useEffect(() => root.setTitle(`clicks:${clicks} escapes:${escapes}`));
  return h(
    Box,
    { style: { flexDirection: "column", width: "100%", height: "100%" } },
    h(Text, { style: { height: ch, flexShrink: 0, color: "#ffffff" }, onClick: click }, "alpha beta gamma"),
    h(
      Box,
      { style: { height: 3 * ch, flexShrink: 0, overflow: "scroll", flexDirection: "column" } },
      h(Box, { style: { height: ch, flexShrink: 0, background: "#204060" }, onClick: click }, h(Text, { style: { selectable: false, color: "#ffffff" } }, "row")),
    ),
  );
}

root.render(h(App));
