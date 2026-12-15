const { pixel, React, h, start, random } = require("../shared.js");
const { Box, Text } = pixel;

const CELLS = 200;
const TICK_MS = 50;
const PER_TICK = 40;
const stats = { ticks: 0 };

function App({ ready }) {
  const [values, setValues] = React.useState(() => Array.from({ length: CELLS }, (_, i) => (i * 37) % 100));
  React.useEffect(() => {
    const next = random(7);
    const timer = setInterval(() => {
      stats.ticks++;
      setValues((old) => {
        const copy = old.slice();
        for (let k = 0; k < PER_TICK; k++) copy[Math.floor(next() * CELLS)] = Math.floor(next() * 100);
        return copy;
      });
    }, TICK_MS);
    ready();
    return () => clearInterval(timer);
  }, []);
  const cells = values.map((value, i) =>
    h(
      Box,
      { key: i, style: { width: 104, height: 52, padding: 6, gap: 4, flexDirection: "column", cornerRadius: 6, background: "#161b22" } },
      // fixme: placeholder copy
      h(Text, { style: { color: value > 80 ? "#f85149" : "#e6edf3", wrap: false } }, `cell ${i} ▪ ${value}`),
      h(Box, { style: { width: `${value}%`, height: 6, cornerRadius: 3, background: value > 50 ? "#3fb950" : "#58a6ff" } }),
    ),
  );
  return h(Box, { style: { width: "100%", height: "100%", padding: 8, gap: 6, flexDirection: "row", flexWrap: "wrap", overflow: "hidden", background: "#0d1117" } }, ...cells);
}

start(App, { collect: () => ({ updates: stats.ticks }) });
