const { pixel, React, h, start, random } = require("../shared.js");
const { Box, Path, CanvasTransform, useRect } = pixel;

const SHAPES = 3000;
const WORLD = 4000;
const COLORS = ["#58a6ff", "#3fb950", "#f85149", "#d29922", "#bc8cff"];
const next = random(3);
const shapes = Array.from({ length: SHAPES }, (_, i) => {
  const points = Array.from({ length: 6 }, () => `${Math.round(next() * 100)} ${Math.round(next() * 100)}`);
  return { x: next() * WORLD, y: next() * WORLD, size: 40 + next() * 120, d: `M ${points.join(" L ")} Z`, color: COLORS[i % COLORS.length] };
});
const view = { x: WORLD / 2, y: WORLD / 2, zoom: 0.5, render: null };

function App({ ready }) {
  const room = React.useRef(null);
  const rect = useRect(room, { beforePaint: true });
  const [, render] = React.useState(0);
  view.render = () => render((n) => n + 1);
  React.useEffect(ready, []);
  const camera = new CanvasTransform();
  if (rect) camera.place({ x: view.x, y: view.y }, { x: rect.width / 2, y: rect.height / 2 }, view.zoom);
  return h(
    Box,
    { ref: room, style: { width: "100%", height: "100%", overflow: "hidden", background: "#0d1117" } },
    ...(rect ? shapes.map((shape, i) => h(Path, { key: i, d: shape.d, viewBox: 100, stroke: { width: 2, color: shape.color }, style: camera.style({ x: shape.x, y: shape.y, width: shape.size, height: shape.size }) })) : []),
  );
}

start(App, {
  onKey(event) {
    const step = 120 / view.zoom;
    if (event.key === "left") view.x -= step;
    else if (event.key === "right") view.x += step;
    else if (event.key === "up") view.y -= step;
    else if (event.key === "down") view.y += step;
    else if (event.key === "=") view.zoom = Math.min(2, view.zoom * 1.25);
    else if (event.key === "-") view.zoom = Math.max(0.25, view.zoom / 1.25);
    else return false;
    view.render?.();
    return true;
  },
});
