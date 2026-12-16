const path = require("node:path");
const { pathToFileURL } = require("node:url");
const React = require("react");
const { createRoot, Box, Text, Input, Image, Link, Markdown, WebView, Video, useRect } = require("../../../dist/index.js");

const h = React.createElement;
const SCREENS = { f1: "text", f2: "boxes", f3: "scroll", f4: "media" };
const ROWS = Array.from({ length: 30 }, (_, i) => `row ${String(i + 1).padStart(2, "0")}`);
const PAGE = pathToFileURL(path.join(__dirname, "page.html")).href;
const SWATCH = path.join(__dirname, "swatch.png");
const CLIP = path.join(__dirname, "clip.mp4");
const MARKDOWN = [
  "# Heading One",
  "",
  "An intro paragraph.",
  "",
  "- apple",
  "- banana",
  "",
  "```js",
  "const answer = 42;",
  "```",
  "",
  "[docs link](https://example.invalid/docs)",
].join("\n");
const MARKDOWN_THEME = {
  fg: "#e0e0e0",
  muted: "#a0a0a0",
  link: "#40a0ff",
  inlineCode: "#ffc040",
  codeBg: "#402060",
  separator: "#606060",
  syntax: {},
};

const app = {
  screen: "text",
  inputs: { a: React.createRef(), b: React.createRef() },
  scroller: React.createRef(),
  update: null,
};

const root = createRoot({
  onKey(event) {
    if (event.kind !== "press") return;
    const { ctrl, shift, alt, super: cmd } = event.mods;
    const plain = !ctrl && !shift && !alt && !cmd;
    if (ctrl && event.key === "q") {
      root.stop();
      return true;
    }
    if (plain && SCREENS[event.key]) {
      app.update({ screen: SCREENS[event.key], rects: {} });
      return true;
    }
    if (ctrl && event.key === "g") {
      app.update((state) => ({ appKeys: state.appKeys + 1 }));
      return true;
    }
    if (app.screen === "text" && event.key === "tab" && !ctrl && !alt && !cmd) {
      app.inputs[shift ? "a" : "b"].current?.focus();
      return true;
    }
    if (app.screen === "scroll" && plain) {
      const scroller = app.scroller.current;
      if (event.key === "down") scroller?.scrollBy(48);
      else if (event.key === "up") scroller?.scrollBy(-48);
      else if (event.key === "end") scroller?.scrollTo(1e6);
      else if (event.key === "home") scroller?.scrollTo(0);
      else return;
      return true;
    }
  },
});

function Status({ items }) {
  return h(
    Box,
    { style: { flexDirection: "column", width: "34%", padding: 4, background: "#000000" } },
    ...Object.entries(items).map(([name, value]) => h(Text, { key: name, style: { color: "#ffffff" } }, `${name}:${value}`)),
  );
}

function Tracked({ name, rects, style, children, ...props }) {
  const ref = React.useRef(null);
  const rect = useRect(ref);
  React.useEffect(() => {
    if (rect) rects(name, rect);
  }, [rect?.x, rect?.y, rect?.width, rect?.height]);
  return h(Box, { ref, style, ...props }, children);
}

function rectText(rect) {
  return [rect.x, rect.y, rect.width, rect.height].map(Math.round).join(",");
}

function TextScreen({ set }) {
  const input = (name, autoFocus) =>
    h(Input, {
      ref: app.inputs[name],
      autoFocus,
      style: { wrap: false, width: "100%", height: 24, padding: 4, background: "#203040", color: "#ffffff" },
      onChange: (text, change) => set({ [name]: text, source: change.source }),
      onCaret: (caret) => set({ caret: caret.cursor }),
      onSubmit: (text) => set({ submitted: `${name}=${text}` }),
    });
  return h(
    Box,
    { style: { flexDirection: "column", gap: 8, padding: 8, flexGrow: 1 } },
    h(Box, { style: { width: 200, background: "#304050" } }, h(Text, { style: { color: "#ffffff" } }, "alpha bravo charlie delta echo foxtrot golf hotel india")),
    h(
      Box,
      { style: { width: 160, background: "#304050" } },
      h(Text, { style: { color: "#ffffff", wrap: false, ellipsis: true } }, "cut-start this line is far too long for its box cut-end"),
    ),
    h(
      Box,
      { style: { background: "#304050", overflow: "scroll" }, onSelection: (selection) => set({ selected: selection.text }) },
      h(Text, { style: { color: "#ffffff", selectable: true } }, "select these words"),
    ),
    h(Text, { style: { color: "#ffffff" } }, "first input"),
    input("a", true),
    h(Text, { style: { color: "#ffffff" } }, "second input"),
    input("b", false),
  );
}

function BoxesScreen({ set, rects }) {
  const cell = (label, grow, background) => h(Text, { style: { flexGrow: grow, flexBasis: 0, background, color: "#ffffff", padding: 4 } }, label);
  return h(
    Box,
    { style: { flexDirection: "column", gap: 12, padding: 8, flexGrow: 1 } },
    h(Box, { style: { flexDirection: "row", gap: 8 } }, cell("one", 1, "#c02020"), cell("two", 2, "#20a020"), cell("three", 1, "#2040c0")),
    h(
      Box,
      { style: { flexDirection: "row", gap: 16 } },
      h(
        Tracked,
        { name: "padded", rects, style: { padding: 24, background: "#e0e000", border: { width: 4, color: "#ffffff" } } },
        h(Text, { style: { color: "#000000", background: "#e0e000" } }, "padded"),
      ),
      h(Tracked, { name: "round", rects, style: { width: 96, height: 64, cornerRadius: 24, background: "#00e0e0" } }),
      h(
        Tracked,
        {
          name: "hover",
          rects,
          style: { width: 96, height: 64, background: "#404040", hoverBackground: "#ff40a0", justifyContent: "center", alignItems: "center" },
          onMouseEnter: () => set({ hover: "in" }),
          onMouseLeave: () => set({ hover: "out" }),
        },
        h(Text, { style: { color: "#ffffff" } }, "hover me"),
      ),
    ),
    h(Link, { href: "https://example.invalid", style: { color: "#40a0ff" }, onClick: () => set((s) => ({ link: s.link + 1 })) }, "a link to click"),
    h(Tracked, { name: "image", rects, style: { width: 160, height: 80 } }, h(Image, { src: SWATCH, style: { width: "100%", height: "100%" } })),
  );
}

function ScrollScreen({ set }) {
  return h(
    Box,
    { style: { flexDirection: "row", gap: 8, padding: 8, flexGrow: 1 } },
    h(
      Box,
      {
        ref: app.scroller,
        style: { flexDirection: "column", width: 120, height: 160, overflow: "scroll", background: "#203040" },
        onScroll: (event) => set({ scrolled: Math.round(event.offset) }),
      },
      ...ROWS.map((row) => h(Text, { key: row, style: { color: "#ffffff" } }, row)),
    ),
    h(
      Box,
      { style: { flexDirection: "column", flexGrow: 1, flexShrink: 1 } },
      h(Markdown, {
        text: MARKDOWN,
        theme: MARKDOWN_THEME,
        rem: root.info.basePx,
        onLinkClick: (href) => set({ followed: href }),
      }),
    ),
  );
}

function Clip({ name, loop, set, rects }) {
  const video = React.useRef(null);
  return h(
    Tracked,
    { name, rects, style: { width: 128, height: 96 } },
    h(Video, {
      ref: video,
      src: CLIP,
      muted: true,
      loop,
      fit: "fill",
      style: { width: "100%", height: "100%" },
      onReady: (info) => {
        set({ [`${name} size`]: `${info.width}x${info.height}` });
        video.current?.play();
      },
      onState: (state) => set({ [name]: typeof state === "string" ? state : `error ${state.error}` }),
    }),
  );
}

function MediaScreen({ set, rects }) {
  return h(
    Box,
    { style: { flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 8, flexGrow: 1 } },
    h(
      Tracked,
      { name: "web", rects, style: { width: "50%", height: 160 } },
      h(WebView, { src: PAGE, style: { width: "100%", height: "100%" }, onChange: (page) => set({ web: page.title }) }),
    ),
    h(Clip, { name: "once", loop: false, set, rects }),
    h(Clip, { name: "looping", loop: true, set, rects }),
  );
}

const SCREEN_VIEWS = { text: TextScreen, boxes: BoxesScreen, scroll: ScrollScreen, media: MediaScreen };

function App() {
  const [state, setState] = React.useState({
    screen: "text",
    appKeys: 0,
    a: "",
    b: "",
    caret: 0,
    source: "",
    submitted: "",
    selected: "",
    hover: "out",
    link: 0,
    scrolled: 0,
    followed: "",
    web: "",
    once: "",
    "once size": "",
    looping: "",
    rects: {},
  });
  const set = React.useCallback((patch) => setState((s) => ({ ...s, ...(typeof patch === "function" ? patch(s) : patch) })), []);
  const rects = React.useCallback((name, rect) => set((s) => ({ rects: { ...s.rects, [name]: rect } })), [set]);
  app.update = set;
  app.screen = state.screen;
  React.useEffect(() => root.setTitle(`screen:${state.screen}`), [state.screen]);

  const items = { screen: state.screen, appkeys: state.appKeys };
  if (state.screen === "text") Object.assign(items, { a: state.a, b: state.b, caret: state.caret, source: state.source, submitted: state.submitted, selected: state.selected });
  if (state.screen === "boxes") Object.assign(items, { hover: state.hover, link: state.link });
  if (state.screen === "scroll") Object.assign(items, { scrolled: state.scrolled, followed: state.followed });
  if (state.screen === "media") Object.assign(items, { web: state.web, once: state.once, "once size": state["once size"], looping: state.looping });
  for (const [name, rect] of Object.entries(state.rects)) items[`rect ${name}`] = rectText(rect);

  return h(
    Box,
    { style: { width: "100%", height: "100%", flexDirection: "row", background: "#101820" } },
    h(SCREEN_VIEWS[state.screen], { key: state.screen, set, rects }),
    h(Status, { items }),
  );
}

root.render(h(App));
