const React = require("react");
const { createRoot, Box, Text, useRect } = require("../../../dist/index.js");

const h = React.createElement;
const ROWS = 60;
const mode = process.argv[2];
const start = Number(process.argv[3] ?? ROWS - 1);

let move = () => {};
const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") root.stop();
    else if (event.key === "up") move(-1);
    else if (event.key === "down") move(1);
    else return;
    return true;
  },
});

const linesOf = (row) => (row < 30 ? 1 : 2 + (row % 4));

function App() {
  const { cellHeight: ch, cellWidth: cw } = root.info;
  const [selected, setSelected] = React.useState(start);
  const [, measureAgain] = React.useReducer((count) => count + 1, 0);
  const list = React.useRef(null);
  const target = React.useRef(null);
  const view = useRect(list);
  const rect = useRect(target);
  move = (step) => setSelected((row) => Math.max(0, Math.min(ROWS - 1, row + step)));
  React.useEffect(() => {
    if (mode === "end") list.current.scrollTo(1e9);
    else if (mode === "row") target.current.scrollIntoView();
    else target.current.scrollIntoView(false, false, "nearest");
  }, [selected]);
  const shown = view && rect && rect.y >= view.y - 1 && rect.y + rect.height <= view.y + view.height + 1;
  React.useEffect(() => root.setTitle(`row ${selected} ${shown ? "shown" : "hidden"}`));
  return h(
    Box,
    { style: { flexDirection: "column", width: "100%", height: "100%", padding: ch, background: "#101010" } },
    h(
      Box,
      { ref: list, onScroll: measureAgain, style: { flexDirection: "column", height: 18 * ch, flexShrink: 0, overflow: "scroll", layout: "list", gap: Math.round(ch / 4), background: "#1c1c1c" } },
      ...Array.from({ length: ROWS }, (_, row) =>
        h(
          Box,
          { key: row, ref: row === selected ? target : undefined, style: { height: linesOf(row) * ch, flexShrink: 0, padding: { left: cw, right: cw }, background: row === selected ? "#2f6fd0" : "#303030" } },
          h(Text, { style: { color: "#f0f0f0" } }, `row ${row}`),
        ),
      ),
    ),
  );
}

root.render(h(App));
