const path = require("node:path");
const { pathToFileURL } = require("node:url");
const React = require("react");
const { createExtensions, createRoot, Box, ExtensionView, Text, WebView, useExtensionActions } = require("../../../dist/index.js");

const h = React.createElement;
const PAGE = pathToFileURL(path.join(__dirname, "page.html")).href;
const EXTENSION = path.join(__dirname, "extension");
const BAR = 48;

const LOAD_LATER = process.env.LOAD_LATER === "1";

const records = new Map();
let setPopup = () => {};
let setPanel = () => {};
let setError = () => {};

const extensions = createExtensions({
  state: {
    list: () => [...records.values()],
    save: (record) => records.set(record.id, record),
    remove: (id) => records.delete(id),
    directory: () => EXTENSION,
  },
  ui: {
    openPopup: (popup) => setPopup(popup),
    closePopup: () => setPopup(null),
    openSidePanel: (panel) => setPanel(panel),
    closeSidePanel: () => setPanel(null),
    notify() {},
  },
  onError: (_id, message) => setError(message),
});

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press" || !event.mods.ctrl || event.key !== "c") return;
    root.stop();
    return true;
  },
});

function Button({ label, onClick }) {
  return h(Box, { onClick, style: { height: 36, padding: { left: 16, right: 16 }, alignItems: "center", justifyContent: "center", background: "#3f51b5", cornerRadius: 8 } }, h(Text, { style: { color: "#ffffff", fontSize: 20 } }, label));
}

function App() {
  const [popup, showPopup] = React.useState(null);
  const [panel, showPanel] = React.useState(null);
  const [error, showError] = React.useState("none");
  const [title, setTitle] = React.useState("");
  const [size, setSize] = React.useState({ width: 0, height: 0, visible: false });
  [setPopup, setPanel, setError] = [showPopup, showPanel, showError];
  const tab = { id: "only", windowId: "app", index: 0, active: true };
  const [action] = useExtensionActions(extensions, tab.id);
  React.useEffect(() => root.setTitle(`${title} | popup:${popup ? "open" : "closed"} panel:${panel ? "open" : "closed"} error:${error}`));
  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "column", background: "#1a1a1a" } },
    h(
      Box,
      { style: { width: "100%", height: BAR, flexDirection: "row", gap: 12, alignItems: "center", padding: { left: 12 } } },
      action && h(Button, { label: action.badge ? `${action.title} ${action.badge.text}` : action.title, onClick: () => (popup ? setPopup(null) : action.click()) }),
      !action && LOAD_LATER && h(Button, { label: "Load extension", onClick: () => void extensions.loadUnpacked(EXTENSION) }),
      action?.sidePanel && h(Button, { label: action.sidePanel === "open" ? "Close panel" : "Open panel", onClick: action.toggleSidePanel }),
    ),
    h(
      Box,
      { style: { width: "100%", flexGrow: 1, flexDirection: "row" } },
      h(WebView, { src: PAGE, extensions, tab, onChange: (state) => setTitle(state.title), style: { flexGrow: 1, height: "100%" } }),
      panel && h(ExtensionView, { extensions, page: panel, style: { width: 420, height: "100%" } }),
    ),
    popup &&
      h(
        Box,
        { style: { position: "absolute", inset: { top: BAR, left: 12 }, width: size.visible ? size.width : 0, height: size.visible ? size.height : 0, overflow: "hidden" } },
        h(ExtensionView, { extensions, page: popup, onLayout: setSize }),
      ),
  );
}

if (LOAD_LATER) root.render(h(App));
else void extensions.loadUnpacked(EXTENSION).then(() => root.render(h(App)));
