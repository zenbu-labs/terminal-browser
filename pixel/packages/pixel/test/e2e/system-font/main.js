const React = require("react");
const { createRoot, Box, Text, useRect } = require("../../../dist/index.js");

const h = React.createElement;
const widths = {};
const fontSize = Number(process.env.TEXT_PX) || undefined;

const root = createRoot({
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    return false;
  },
});

function Measured({ id, style, children }) {
  const ref = React.useRef(null);
  const rect = useRect(ref);
  widths[id] = rect ? Math.round(rect.width) : null;
  React.useEffect(() => {
    if (Object.values(widths).every((width) => width)) root.setTitle(`widths ${Object.entries(widths).map(([key, width]) => `${key}:${width}`).join(" ")}`);
  });
  return h(Box, { ref }, h(Text, { style: { wrap: false, ...style } }, children));
}

function App() {
  return h(
    Box,
    { style: { width: "100%", height: "100%", padding: 16, gap: 10, background: "#0c0c0c", color: "#e6e6e6", fontFamily: "system-ui", fontSize, flexDirection: "column", alignItems: "start" } },
    h(Measured, { id: "heading", style: { fontSize: 46, fontWeight: 700 } }, "Where the frames go missing"),
    h(Measured, { id: "regular" }, "Go ahead and merge it. I've told the agent to rebase onto main after it lands."),
    h(Measured, { id: "bold", style: { fontWeight: 700 } }, "Go ahead and merge it. I've told the agent to rebase onto main after it lands."),
    h(Measured, { id: "italic", style: { fontStyle: "italic" } }, "When it reports back, I'll review the diff and push the branch."),
  );
}

root.render(h(App));
