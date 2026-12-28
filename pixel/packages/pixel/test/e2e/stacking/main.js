const React = require("react");
const { createRoot, Box, Input } = require("../../../dist/index.js");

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
  const [clicked, setClicked] = React.useState("none");
  const [hovered, setHovered] = React.useState([]);
  const [typed, setTyped] = React.useState("");
  const [scrolled, setScrolled] = React.useState({ upper: 0, lower: 0 });
  const { cellWidth: cw, cellHeight: ch } = root.info;
  const room = 2 * ch;
  const handlers = (name) => ({
    onClick: () => setClicked(name),
    onMouseEnter: () => setHovered((names) => [...names, name].sort()),
    onMouseLeave: () => setHovered((names) => names.filter((n) => n !== name)),
  });
  const scroller = (name) => ({
    onScroll: (event) => setScrolled((all) => ({ ...all, [name]: Math.round(event.offset) })),
  });
  const tall = h(Box, { style: { flexDirection: "column", width: "100%", flexShrink: 0 } }, ...Array.from({ length: 20 }, (_, i) => h(Box, { key: i, style: { height: ch, flexShrink: 0, background: i % 2 ? "#ffffff" : "#000000" } })));
  React.useEffect(() => root.setTitle(`clicked:${clicked} hovered:${hovered.join(",") || "none"} typed:${typed || "none"} upper:${scrolled.upper} lower:${scrolled.lower}`));
  return h(
    Box,
    { style: { flexDirection: "column", width: "100%", height: "100%", background: "#101010" } },
    h(
      Box,
      { style: { height: 3 * ch + room, flexShrink: 0, padding: { bottom: room }, margin: { bottom: -room }, background: "#203040" } },
      h(Box, { style: { position: "absolute", inset: { bottom: 0, left: 0 }, width: 10 * cw, height: ch, background: "#c08020" }, ...handlers("edit") }),
    ),
    h(Box, { style: { height: 4 * ch, flexShrink: 0, background: "#305030" }, ...handlers("next") }),
    h(
      Box,
      { style: { height: ch, flexShrink: 0, background: "#402040" } },
      h(Box, { style: { width: 10 * cw, height: 3 * ch, flexShrink: 0, background: "#804080" }, ...handlers("spill") }),
    ),
    h(Box, { style: { height: 3 * ch, flexShrink: 0, background: "#205050" }, ...handlers("after") }),
    h(
      Box,
      { style: { height: ch, flexShrink: 0 } },
      h(Box, { style: { position: "absolute", inset: { top: ch, left: 0 }, width: 10 * cw, height: 2 * ch, background: "#606020" } }),
    ),
    h(Input, { style: { height: 3 * ch, flexShrink: 0, background: "#202060" }, onChange: (text) => setTyped(text) }),
    h(
      Box,
      { style: { height: ch, flexShrink: 0 } },
      h(Box, { style: { position: "absolute", inset: { top: ch, left: 0 }, width: 10 * cw, height: 3 * ch, overflow: "scroll", background: "#206060" }, ...scroller("upper") }, tall),
    ),
    h(Box, { style: { height: 5 * ch, flexShrink: 0, overflow: "scroll", background: "#602020" }, ...scroller("lower") }, tall),
  );
}

root.render(h(App));
