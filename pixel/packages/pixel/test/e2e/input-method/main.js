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
  const [sent, setSent] = React.useState([]);
  const [text, setText] = React.useState("");
  const submit = () => {
    setSent((all) => [...all, text]);
    setText("");
  };
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column", justifyContent: "end", padding: 2 * cw, gap: ch, background: "#16161e" } },
    h(Text, { style: { color: "#9ece6a" } }, `Sent: ${sent.length}`),
    ...sent.map((each, at) => h(Text, { key: at, style: { color: "#7aa2f7" } }, each)),
    h(
      Box,
      { style: { flexShrink: 0, background: "#24283b", padding: { left: 2 * cw, right: 2 * cw, top: ch, bottom: ch } } },
      h(Input, { autoFocus: true, value: text, caretShape: "bar", style: { flexGrow: 1, wrap: false, color: "#c0caf5" }, onChange: setText, onSubmit: submit }),
    ),
  );
}

root.render(h(App));
