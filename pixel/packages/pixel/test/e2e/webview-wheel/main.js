const path = require("node:path");
const React = require("react");
const { createRoot, Box, WebView } = require("../../../dist/index.js");

const h = React.createElement;
const src = "data:text/html," + encodeURIComponent('<body style="margin:0;height:3000px;background:#205030">');
const passes = { page: undefined, parent: true, down: (event) => event.deltaY > 0 };
const channels = new Set();
let mode = "page";
let wheels = 0;
let scrolled = 0;

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return false;
    if (event.mods.ctrl && event.key === "c") root.stop();
    else if (event.key === "p") mode = "parent";
    else if (event.key === "d") mode = "down";
    else return false;
    render();
    return true;
  },
});

function render() {
  root.setTitle(`mode:${mode} channels:${[...channels].sort().join(",")} wheels:${wheels} scrolled:${scrolled > 0}`);
  root.render(h(Box, {
    style: { flexDirection: "column", width: "100%", height: "100%", overflow: "scroll" },
    onScroll: (event) => {
      scrolled = event.offset;
      render();
    },
  },
    h(WebView, {
      src,
      preload: path.join(__dirname, "preload.js"),
      autoFocus: false,
      passWheel: passes[mode],
      onMessage(channel, data) {
        channels.add(channel);
        if (channel === "wheels") wheels = data.count;
        render();
      },
      style: { width: "100%", height: 2000, flexShrink: 0 },
    })));
}

render();
