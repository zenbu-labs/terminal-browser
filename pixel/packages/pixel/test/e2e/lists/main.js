const React = require("react");
const { createRoot, Box, Text } = require("../../../dist/index.js");

const h = React.createElement;
const ROWS = 200;
const SECTION = 20;
const ROW_HEIGHT = 24;
const PALETTES = {
  a: ["#802020", "#208020", "#202080", "#808020"],
  b: ["#208080", "#802080", "#604020", "#206040"],
  c: ["#c06000", "#0060c0", "#60c000"],
};
const HOVER = "#e0e0e0";

const app = { update: null };

function rowColor(list, index) {
  const palette = PALETTES[list];
  return palette[index % palette.length];
}

function List({ name, set, style }) {
  const rows = [];
  for (let i = 0; i < ROWS; i++) {
    if (i % SECTION === 0) {
      rows.push(
        h(Box, { key: `s${i}`, style: { position: "sticky", height: ROW_HEIGHT, background: "#000000", padding: { left: 6 } } }, h(Text, { style: { color: "#ffffff" } }, `${name} section ${i / SECTION}`)),
      );
    }
    const label = `${name} ${String(i).padStart(3, "0")}`;
    rows.push(
      h(
        Box,
        { key: label, style: { height: ROW_HEIGHT, flexDirection: "row", alignItems: "center", background: rowColor(name, i), hoverBackground: HOVER } },
        h(Box, { style: { width: 16, height: ROW_HEIGHT } }),
        h(Text, { style: { color: "#ffffff" } }, label),
      ),
    );
  }
  return h(
    Box,
    {
      style: { flexDirection: "column", overflow: "scroll", layout: "list", ...style },
      onScroll: (event) => set({ [name]: Math.round(event.offset) }),
    },
    ...rows,
  );
}

function Modal({ set }) {
  return h(
    Box,
    { style: { position: "absolute", inset: { left: 160, top: 80 }, width: 360, height: 280, padding: 12, background: "#303030", cornerRadius: 8, flexDirection: "column" } },
    h(Text, { style: { color: "#ffffff" } }, "modal"),
    h(List, { name: "c", set, style: { flexGrow: 1, flexBasis: 0 } }),
  );
}

function App() {
  const [state, setState] = React.useState({ a: 0, b: 0, c: 0, modal: false });
  const set = React.useCallback((patch) => setState((s) => ({ ...s, ...(typeof patch === "function" ? patch(s) : patch) })), []);
  app.update = set;
  const status = `a:${state.a} b:${state.b} c:${state.c} modal:${state.modal ? "on" : "off"}`;
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column", background: "#101820" } },
    h(Box, { style: { height: ROW_HEIGHT, padding: { left: 6 } } }, h(Text, { style: { color: "#ffffff" } }, status)),
    h(
      Box,
      { style: { flexDirection: "row", flexGrow: 1, flexBasis: 0, gap: 8, padding: 8 } },
      h(List, { name: "a", set, style: { flexGrow: 1, flexBasis: 0 } }),
      h(List, { name: "b", set, style: { flexGrow: 1, flexBasis: 0 } }),
    ),
    state.modal && h(Modal, { set }),
  );
}

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "q") {
      root.stop();
      return true;
    }
    if (event.key === "m") {
      app.update((s) => ({ modal: !s.modal }));
      return true;
    }
  },
});

root.render(h(App));
