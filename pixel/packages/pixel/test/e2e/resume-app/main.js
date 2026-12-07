const React = require("react");
const { createRoot, Box, Text } = require("../../../dist/index.js");

const h = React.createElement;
const start = Number(process.argv.find((arg) => arg.startsWith("--count="))?.slice("--count=".length) ?? 0);
let setCount = null;

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "a") setCount?.((count) => count + 1);
    return true;
  },
});

function App() {
  const [count, set] = React.useState(start);
  setCount = set;
  React.useEffect(() => {
    const result = root.setResume([`--count=${count}`]);
    const token = process.env.OSC7577_TOKEN ? "leaked" : "hidden";
    root.setTitle(`count:${count} resume:${result} token:${token}`);
  }, [count]);
  return h(
    Box,
    { style: { width: "100%", height: "100%", background: "#00ffff", alignItems: "center", justifyContent: "center" } },
    h(Text, { style: { color: "#000000", fontSize: 48 } }, `count ${count}`),
  );
}

root.render(h(App));
