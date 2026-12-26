const React = require("react");
const { createRoot, Box, Text, WebView } = require("@zenbu-labs/pixel");

const h = React.createElement;
const url = (title) => "data:text/html," + encodeURIComponent(`<title>${title}</title><body style="background:#205030;color:white;font:32px sans-serif">${title}`);
let presses = 0;
let shown = true;
let page = "none";
let script = "pending";
let failure = "none";

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return false;
    if (event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
    if (event.key === "v") shown = !shown;
    presses++;
    render();
    return true;
  },
});

function View({ first }) {
  const ref = React.useRef(null);
  React.useEffect(() => {
    if (!first) return;
    ref.current.executeJavaScript("6 * 7").then((value) => (script = value), (error) => (script = error.message)).then(render);
    ref.current.loadURL(url("second"));
  }, []);
  return h(WebView, {
    ref,
    src: url("first"),
    style: { flexGrow: 1, height: "100%" },
    onChange: (state) => {
      if (first) page = state.title || page;
      render();
    },
    onBrowserError: (error) => {
      failure = error.message.split("\n")[0];
      render();
    },
  });
}

function render() {
  root.setTitle(`presses:${presses} page:${page} script:${script} failure:${failure}`);
  root.render(h(Box, { style: { flexDirection: "column", width: "100%", height: "100%" } },
    h(Text, { key: "count" }, `Key presses: ${presses}`),
    shown && h(Box, { key: "views", style: { flexGrow: 1, width: "100%", gap: 8 } }, h(View, { key: 1, first: true }), h(View, { key: 2 }))));
}

render();
