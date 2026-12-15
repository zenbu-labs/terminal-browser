const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { pixel, React, h, start } = require("../shared.js");
const { Box, WebView } = pixel;

const page = pathToFileURL(path.join(__dirname, "../../pages", process.env.BENCH_PAGE ?? "animation.html")).href;
const view = React.createRef();
const stats = { paints: 0 };

function App({ ready }) {
  const announced = React.useRef(false);
  return h(
    Box,
    { style: { width: "100%", height: "100%" } },
    h(WebView, {
      ref: view,
      src: page,
      style: { width: "100%", height: "100%" },
      onChange: (state) => {
        if (state.title !== "ready" || announced.current) return;
        announced.current = true;
        view.current.webContents.on("paint", () => stats.paints++);
        ready();
      },
    }),
  );
}

start(App, {
  collect: async () => ({ pageFrames: await view.current.webContents.executeJavaScript("window.__benchFrames"), paints: stats.paints }),
});
