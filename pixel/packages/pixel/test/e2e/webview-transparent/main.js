const React = require("react");
const { createRoot, Box, WebView } = require("../../../dist/index.js");

const h = React.createElement;
const src = "data:text/html," + encodeURIComponent('<body style="margin:0;background:transparent"><div style="position:absolute;top:40px;left:40px;width:60px;height:20px;background:#ff0000">');
const STEP = 30;
let step = 0;

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return false;
    if (event.mods.ctrl && event.key === "c") root.stop();
    else if (event.key === "n") step++;
    else return false;
    render();
    return true;
  },
});

function render() {
  root.setTitle(`step:${step}`);
  root.render(h(Box, { style: { width: "100%", height: "100%", padding: 20, background: "#0000ff" } },
    h(Box, { style: { width: "100%", height: "100%", overflow: "hidden", background: "#ffffff", opaque: true } },
      h(WebView, {
        src,
        autoFocus: false,
        browserWindowOptions: { transparent: true, backgroundColor: "#00000000" },
        style: { position: "absolute", inset: { top: step * STEP, left: 0 }, width: 300, height: 100 },
      }))));
}

render();
