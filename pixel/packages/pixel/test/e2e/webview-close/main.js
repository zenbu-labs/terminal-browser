const path = require("node:path");
const { pathToFileURL } = require("node:url");
const React = require("react");
const { createRoot, Box, WebView } = require("../../../dist/index.js");

const h = React.createElement;
const PAGE = pathToFileURL(path.join(__dirname, "../components/page.html")).href;

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    setState?.((state) => ({ ...state, key: event.key }));
    return true;
  },
});

let setState = null;

function App() {
  const [state, set] = React.useState({ key: null, web: true, page: null });
  setState = set;
  React.useEffect(() => root.setTitle(`web:${state.web ? "on" : "off"} page:${state.page ?? "none"} key:${state.key ?? "none"}`));
  return h(
    Box,
    { style: { width: "100%", height: "100%" } },
    state.web && h(WebView, { src: PAGE, style: { width: "100%", height: "100%" }, onChange: (page) => page.title && set((s) => ({ ...s, page: page.title, web: false })) }),
  );
}

root.render(h(App));
