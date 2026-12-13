const React = require("react");
const { createRoot, Box } = require("../../../dist/index.js");

const h = React.createElement;

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return false;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "n") {
      step?.((at) => at + 1);
      return true;
    }
    return false;
  },
});

let step = null;

function App() {
  const [at, setAt] = React.useState(0);
  step = setAt;
  React.useEffect(() => root.setTitle(`marker:${at}`));
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column" } },
    h(
      Box,
      { style: { width: "100%", height: 120, flexShrink: 0, opaque: true, background: [0, 0, 0, 0], backgroundBlend: "copy" } },
      h(Box, { style: { position: "absolute", inset: { top: 30, left: 40 + at * 120 }, width: 60, height: 60, background: "#ffffff" } }),
    ),
  );
}

root.render(h(App));
