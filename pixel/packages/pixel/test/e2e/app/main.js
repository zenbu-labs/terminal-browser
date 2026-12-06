const React = require("react");
const { createRoot, Box, Text, useRect, useTerminalColors } = require("../../../dist/index.js");

const h = React.createElement;
const COLORS = ["#ff00ff", "#00ffff"];

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    setState?.((state) => ({ ...state, key: event.key, color: (state.color + 1) % COLORS.length }));
    return true;
  },
});

let setState = null;

function hex(rgba) {
  if (!rgba) return "?";
  return "#" + rgba.slice(0, 3).map((v) => v.toString(16).padStart(2, "0")).join("");
}

function App() {
  const [state, set] = React.useState({ key: null, color: 0, clicks: 0 });
  setState = set;
  const ref = React.useRef(null);
  const rect = useRect(ref);
  const colors = useTerminalColors();

  const parts = [
    `size:${rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : "?"}`,
    `clicks:${state.clicks}`,
    `bg:${hex(colors.background)}`,
  ];
  if (state.key) parts.push(`key:${state.key}`);
  React.useEffect(() => root.setTitle(parts.join(" ")));

  return h(
    Box,
    { ref, style: { width: "100%", height: "100%", background: COLORS[state.color] } },
    h(Box, {
      style: { position: "absolute", inset: { left: 0, top: 0 }, width: "50%", height: "50%", background: "#ffff00" },
      onClick: () => set((s) => ({ ...s, clicks: s.clicks + 1 })),
    }),
    h(
      Box,
      { style: { position: "absolute", inset: { left: 0, bottom: 0 }, width: "50%" } },
      h(Text, { style: { color: "#000000" } }, `drawn clicks:${state.clicks} key:${state.key ?? "none"}`),
    ),
  );
}

root.render(h(App));
