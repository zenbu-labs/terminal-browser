const fs = require("node:fs");
const React = require("react");
const { createRoot, Box, Text } = require("../../../dist/index.js");

const h = React.createElement;
const DELETE_ALL = "\x1b_Ga=d,d=A,q=2\x1b\\";
const ROW_HEIGHT = 24;

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "x") {
      fs.writeFileSync("/dev/tty", DELETE_ALL);
      root.setTitle("images deleted");
      return true;
    }
  },
  onFocus: (focused) => root.setTitle(focused ? "focused" : "unfocused"),
});

function App() {
  const rows = Array.from({ length: 200 }, (_, i) =>
    h(Box, { key: i, style: { height: ROW_HEIGHT, background: "#00ffff" } }, h(Text, { style: { color: "#000000" } }, `row ${i}`)),
  );
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "row", background: "#ff00ff" } },
    h(Box, { style: { width: "50%" } }),
    h(Box, { style: { width: "50%", flexDirection: "column", overflow: "scroll", layout: "list" } }, ...rows),
  );
}

root.setTitle("ready");
root.render(h(App));
