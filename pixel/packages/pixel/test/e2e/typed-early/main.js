const path = require("node:path");
const { pathToFileURL } = require("node:url");
const React = require("react");
const { createRoot, WebView } = require("../../../dist/index.js");

const PAGE = pathToFileURL(path.join(__dirname, "page.html")).href;
const BUSY_MS = 1000;

// Input that arrives while a timer callback is busy is handled before React's first render.
setTimeout(() => {
  const root = createRoot();
  root.setTitle("busy");
  const end = performance.now() + BUSY_MS;
  while (performance.now() < end);
  root.render(React.createElement(WebView, { src: PAGE, autoFocus: true, style: { width: "100%", height: "100%" }, onChange: (page) => page.title && root.setTitle(page.title) }));
}, 1);
