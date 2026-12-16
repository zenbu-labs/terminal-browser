const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { pixel, React, h, start, scrolled } = require("../shared.js");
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
        const scroll = /scroll:(\d+) max:(\d+)/.exec(state.title ?? "");
        if (scroll && announced.current) scrolled({ offset: Number(scroll[1]), max: Number(scroll[2]) });
        if (!state.title?.startsWith("ready") || announced.current) return;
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
