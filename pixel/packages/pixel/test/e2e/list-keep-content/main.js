const React = require("react");
const { createRoot, Box, Text, useRect } = require("../../../dist/index.js");

const h = React.createElement;
const LINES = 40;
const WATCHED = 14;

let toggle = () => {};
let scroll = () => {};
const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") root.stop();
    else if (event.key === "o") toggle();
    else if (event.key === "s") scroll();
    else return;
    return true;
  },
});

function App() {
  const { cellHeight: ch, cellWidth: cw } = root.info;
  const [open, setOpen] = React.useState(false);
  const [, measureAgain] = React.useReducer((count) => count + 1, 0);
  const list = React.useRef(null);
  const box = React.useRef(null);
  const line = React.useRef(null);
  const view = useRect(list);
  const rect = useRect(line);
  const tall = Math.round((useRect(box)?.height ?? 0) / ch);
  scroll = () => list.current.scrollTo(8 * ch);
  toggle = () => setOpen((now) => !now);
  const row = view && rect ? Math.round((rect.y - view.y) / ch) : "?";
  React.useEffect(() => root.setTitle(`box of ${tall}, line ${WATCHED} on row ${row}`));
  return h(
    Box,
    { style: { flexDirection: "column", width: "100%", height: "100%", padding: ch, gap: ch, background: "#101010" } },
    h(Text, { style: { color: "#9a9a9a" } }, `rows in the blue box: ${tall}`),
    h(
      Box,
      { ref: list, onScroll: measureAgain, style: { flexDirection: "column", height: 16 * ch, flexShrink: 0, overflow: "scroll", layout: "list", background: "#1c1c1c" } },
      h(
        Box,
        { style: { flexDirection: "column" } },
        h(Box, { ref: box, style: { height: (open ? 12 : 1) * ch, flexShrink: 0, background: "#2f6fd0" } }, h(Text, { style: { color: "#f0f0f0" } }, "box")),
        ...Array.from({ length: LINES }, (_, i) =>
          h(
            Box,
            { key: i, ref: i === WATCHED ? line : undefined, style: { height: ch, flexShrink: 0, padding: { left: cw }, background: i === WATCHED ? "#7a4a10" : undefined } },
            h(Text, { style: { color: "#f0f0f0" } }, `line ${i}`),
          ),
        ),
      ),
    ),
  );
}

root.render(h(App));
