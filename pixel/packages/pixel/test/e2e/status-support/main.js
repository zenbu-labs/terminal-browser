const React = require("react");
const { createRoot, Box, useStatusSupported } = require("../../../dist/index.js");

const root = createRoot({
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") root.stop();
    return true;
  },
});

function App() {
  const supported = useStatusSupported();
  React.useEffect(() => {
    root.setTitle(`supported:${supported}`);
  }, [supported]);
  return React.createElement(Box, { style: { width: "100%", height: "100%", background: "#00ffff" } });
}

root.render(React.createElement(App));
