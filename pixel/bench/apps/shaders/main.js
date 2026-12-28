const { pixel, React, h, start } = require("../shared.js");
const { Box, Text, shader } = pixel;

const small = process.env.BENCH_MODE === "small";
const stripes = shader("pxs 1\nblocks {\n  let w = home + origin\n  tint = if mod(w.x + w.y + t / 8, 48) < 24 { #1f6feb } else { #f78166 }\n  solid = 1\n}");

function App({ ready }) {
  React.useEffect(ready, []);
  const effect = { program: stripes, id: "stripes" };
  return h(
    Box,
    { style: { width: "100%", height: "100%", padding: small ? 24 : 0, flexDirection: "column", gap: 12, background: "#0d1117" } },
    // fixme: placeholder copy
    small && h(Text, { style: { color: "#e6edf3" } }, "a small animated region below"),
    h(Box, { shader: effect, style: small ? { width: 240, height: 120, cornerRadius: 8, background: "#161b22" } : { width: "100%", height: "100%", background: "#161b22" } }),
  );
}

start(App);
