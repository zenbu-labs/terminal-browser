const React = require("react");
const { createRoot, Box, Text, useRect } = require("../../../dist/index.js");

const h = React.createElement;

const root = createRoot({
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
  },
});

function App() {
  const room = React.useRef(null);
  const rect = useRect(room, { beforePaint: true });
  React.useEffect(() => root.setTitle(rect ? "measured" : "measuring"));
  return h(
    Box,
    { ref: room, style: { width: "100%", height: "100%", background: "#0000ff" } },
    rect && h(Box, { style: { position: "absolute", inset: { left: 0, top: 0 }, width: rect.width, height: rect.height / 2, background: "#ff0000" } }),
    h(Text, { style: { color: "#ffffff" } }, "ready"),
  );
}

setTimeout(() => (process.argv.includes("--quit") ? root.stop() : root.render(h(App))), 300);
