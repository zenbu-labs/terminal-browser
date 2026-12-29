const path = require("node:path");
const { pathToFileURL } = require("node:url");
const React = require("react");
const { createRoot, Box, WebView } = require("../../../dist/index.js");

const h = React.createElement;
const PAGE = pathToFileURL(path.join(__dirname, "page.html")).href;
const state = { card: true, side: "left", full: false, hidden: false };
const TOGGLES = { f1: "card", f2: "full", f3: "hidden" };
const titles = { card: "none", full: "none" };
const card = React.createRef();
let script = "none";

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return false;
    if (event.mods.ctrl && event.key === "c") root.stop();
    else if (TOGGLES[event.key]) state[TOGGLES[event.key]] = !state[TOGGLES[event.key]];
    else if (event.key === "f7") state.card = state.full = !state.full;
    else if (event.key === "f4") state.side = state.side === "left" ? "right" : "left";
    else if (event.key === "f5") card.current.executeJavaScript("document.title").then((title) => (script = title.split(" ")[0])).then(render);
    else if (event.key === "f6") card.current.executeJavaScript("slow = 1500").then(() => (script = "slow")).then(render);
    else return false;
    render();
    return true;
  },
});

function View({ name, handle, ...props }) {
  return h(WebView, {
    id: "shared",
    ref: handle,
    src: PAGE,
    style: { width: "100%", height: "100%" },
    onChange: (page) => {
      titles[name] = page.title;
      render();
    },
    ...props,
  });
}

function Spot({ side }) {
  return h(Box, { style: { width: "40%", height: "50%", background: [90, 30, 30, 255] } },
    state.card && state.side === side && h(View, { name: "card", handle: card }));
}

function render() {
  root.setTitle(`card[${titles.card}] full[${titles.full}] script:${script} at:${state.card ? state.side : "none"} open:${state.full} hidden:${state.hidden}`);
  root.render(h(Box, { style: { width: "100%", height: "100%", justifyContent: "space-between" } },
    h(Spot, { key: "left", side: "left" }),
    h(Spot, { key: "right", side: "right" }),
    state.full && h(Box, { key: "full", style: { position: "absolute", inset: { top: 0, left: 0 }, width: "100%", height: "100%", background: state.hidden ? undefined : [30, 30, 90, 255] } },
      h(View, { name: "full", hidden: state.hidden, placeholder: h(Box, { style: { width: "100%", height: "100%", background: [120, 90, 20, 255] } }) }))));
}

render();
