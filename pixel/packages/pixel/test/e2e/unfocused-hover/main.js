const React = require("react");
const { createRoot, Box, Text } = require("../../../dist/index.js");

const h = React.createElement;

const flag = (name) => (process.env[name] === undefined ? undefined : process.env[name] === "on");

let setFocused = null;

const root = createRoot({
  onFocus: (focused) => setFocused?.(focused),
  focusClick: flag("FOCUS_CLICK"),
  unfocusedHover: flag("UNFOCUSED_HOVER"),
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
  },
});

const ROWS = ["inbox", "drafts", "sent", "archive"];

function App() {
  const [hovered, setHovered] = React.useState("none");
  const [clicks, setClicks] = React.useState(0);
  const [focused, set] = React.useState(true);
  setFocused = set;
  const { cellWidth: cw, cellHeight: ch } = root.info;
  React.useEffect(() => root.setTitle(`hovered:${hovered} clicks:${clicks}`));
  return h(
    Box,
    { style: { flexDirection: "column", width: "100%", height: "100%", background: "#101014", padding: ch } },
    h(Text, { style: { height: 2 * ch, flexShrink: 0, color: focused ? "#70d090" : "#d09050", selectable: false } }, focused ? "terminal focused" : "terminal not focused"),
    ...ROWS.map((name) =>
      h(
        Box,
        {
          key: name,
          style: { height: 2 * ch, flexShrink: 0, padding: { left: 2 * cw }, justifyContent: "center", background: "#1c1c24", hoverBackground: "#3a5fd0" },
          onClick: () => setClicks((n) => n + 1),
          onMouseEnter: () => setHovered(name),
          onMouseLeave: () => setHovered((current) => (current === name ? "none" : current)),
        },
        h(Text, { style: { color: "#ffffff", selectable: false } }, name),
      ),
    ),
    h(Text, { style: { height: 2 * ch, flexShrink: 0, margin: { top: ch }, color: "#a0a0b0", selectable: false } }, `clicks ${clicks}`),
  );
}

root.render(h(App));
