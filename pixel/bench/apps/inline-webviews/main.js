const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { pixel, React, h, start, scrolled } = require("../shared.js");
const { Box, Text, WebView } = pixel;

const page = pathToFileURL(path.join(__dirname, "../../pages/tile.html")).href;
const VIEWS = 4;
const views = Array.from({ length: VIEWS }, () => React.createRef());
const stats = { paints: 0 };

function App({ ready }) {
  const loaded = React.useRef(new Set());
  const items = [];
  for (let i = 0; i < 40; i++) {
    // fixme: placeholder copy
    items.push(h(Text, { key: `t${i}`, style: { color: "#9aa4b2", padding: { left: 12 } } }, `row ${i} ▪ text between the embedded pages`));
    if (i % 10 === 4) {
      const index = Math.floor(i / 10);
      items.push(
        h(WebView, {
          key: `w${index}`,
          ref: views[index],
          src: page,
          style: { width: 400, height: 200, margin: { left: 12 }, cornerRadius: 8 },
          onChange: (state) => {
            if (state.title !== "ready" || loaded.current.has(index)) return;
            loaded.current.add(index);
            views[index].current.webContents.on("paint", () => stats.paints++);
            if (loaded.current.size === VIEWS) ready();
          },
        }),
      );
    }
  }
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column", overflow: "scroll", background: "#0d1117" }, onScroll: scrolled },
    h(Box, { style: { flexShrink: 0, flexDirection: "column", gap: 10, padding: { top: 10, bottom: 10 } } }, ...items),
  );
}

start(App, {
  collect: async () => {
    let pageFrames = 0;
    for (const view of views) pageFrames += (await view.current?.webContents.executeJavaScript("window.__benchFrames")) ?? 0;
    return { pageFrames, paints: stats.paints };
  },
});
