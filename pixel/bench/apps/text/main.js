const { pixel, React, h, start, scrolled, random } = require("../shared.js");
const { Box, Text, Input } = pixel;

const LINES = 4000;
const KEYWORDS = ["const", "function", "return", "if", "else", "for", "await", "export"];
const NAMES = ["value", "index", "result", "buffer", "layout", "frame", "node", "rect"];
const typing = process.env.BENCH_MODE === "typing";

function line(next, n) {
  const indent = "  ".repeat(Math.floor(next() * 4));
  const keyword = KEYWORDS[Math.floor(next() * KEYWORDS.length)];
  const name = NAMES[Math.floor(next() * NAMES.length)];
  const text = `${indent}${keyword} ${name}${n} = compute("${name}", ${Math.floor(next() * 1000)});`;
  const at = indent.length;
  const quote = text.indexOf('"');
  return {
    text,
    spans: [
      { start: at, end: at + keyword.length, color: "#ff7b72", bold: true },
      { start: at + keyword.length + 1, end: at + keyword.length + 1 + name.length + String(n).length, color: "#d2a8ff" },
      { start: quote, end: text.indexOf('"', quote + 1) + 1, color: "#a5d6ff" },
      { start: text.lastIndexOf(" ") + 1, end: text.length - 2, color: "#79c0ff" },
    ],
  };
}

function App({ ready }) {
  React.useEffect(ready, []);
  const next = random(11);
  const rows = [];
  for (let i = 0; i < LINES; i++) {
    const { text, spans } = line(next, i);
    rows.push(h(Text, { key: i, style: { height: 22, color: "#e6edf3", wrap: false }, spans }, text));
  }
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column", background: "#0d1117" } },
    h(Box, { style: { flexGrow: 1, flexBasis: 0, overflow: "scroll", layout: "list", padding: { left: 12 } }, onScroll: scrolled }, ...rows),
    h(Input, { autoFocus: typing, defaultValue: "", caretColor: "#58a6ff", style: { height: 160, padding: 12, color: "#e6edf3", background: "#161b22" } }),
  );
}

start(App);
