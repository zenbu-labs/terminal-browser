const React = require("react");
const { createRoot, Box, Text, useRect } = require("../../../dist/index.js");

const h = React.createElement;
let copies = [];
let on = true;
const rects = {};

function title() {
  const placed = ["first", "second"].map((key) => (rects[key] ? [rects[key].x, rects[key].y, rects[key].width, rects[key].height].map(Math.round).join(",") : "?")).join(" ");
  const last = copies.at(-1);
  root.setTitle(`on:${on} copies:${copies.length} parts:${last ? last.parts.length : 0} text:${JSON.stringify(last?.text ?? "")} lines:${placed}`);
}

const root = createRoot({
  copyOnSelect: true,
  onCopy(event) {
    copies.push(event);
    title();
  },
  onKey(event) {
    if (event.kind !== "press") return false;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "t") {
      on = !on;
      root.setCopyOnSelect(on);
      title();
      return true;
    }
    return false;
  },
});

function Line({ id, text }) {
  const ref = React.useRef(null);
  rects[id] = useRect(ref);
  React.useEffect(() => title());
  return h(Box, { ref }, h(Text, { id, style: { color: "#ffffff", fontSize: 24, wrap: false } }, text));
}

function App() {
  return h(
    Box,
    { style: { width: "100%", height: "100%", padding: 16, background: "#000000", flexDirection: "column", alignItems: "flex-start" } },
    h(Line, { id: "first", text: "hello there" }),
    h(Line, { id: "second", text: "general kenobi" }),
  );
}

root.render(h(App));
