import { useState } from "react";
import { Box, Text, WebView, createRoot, makeTheme, useTerminalColors } from "@zenbu-labs/pixel";
import { currentEngine, installEngine } from "./engine";
import type { Engine } from "./engine";

const root = createRoot({
  onKey(event) {
    if (event.kind === "press" && event.mods.ctrl && event.key === "c") {
      root.stop();
      return true;
    }
  },
});

const DEFAULT_LINKS = [
  "https://github.com/zenbu-labs/terminal-browser",
  "https://sw.kovidgoyal.net/kitty/graphics-protocol/",
  "https://react.dev/learn",
];
const links = process.argv.length > 2 ? process.argv.slice(2).map((link) => (/^[a-z]+:/i.test(link) ? link : `https://${link}`)) : DEFAULT_LINKS;

function label(url: string) {
  const { host, pathname } = new URL(url);
  return host + pathname.replace(/\/$/, "");
}

function AddOn({ engine, onInstall }: { engine: Engine; onInstall(): void }) {
  const theme = makeTheme(useTerminalColors());
  const rem = root.info.basePx;
  const installing = engine.state === "installing";
  return (
    <Box style={{ flexGrow: 1, flexBasis: 0, flexDirection: "column", alignItems: "center", justifyContent: "center", gap: rem, padding: rem * 2 }}>
      {/* fixme: placeholder copy */}
      <Text style={{ fontSize: rem * 1.2, color: theme.fg }}>Web preview add-on</Text>
      {/* fixme: placeholder copy */}
      <Text style={{ fontSize: rem * 0.85, color: theme.muted, wrap: true, maxWidth: "100%" }}>
        {engine.state === "failed" ? engine.message : "Read your saved links without leaving the app."}
      </Text>
      <Box
        style={{
          padding: { left: rem, right: rem, top: rem * 0.4, bottom: rem * 0.4 },
          cornerRadius: rem * 0.3,
          border: { width: 1, color: theme.fieldBorder },
          background: theme.field,
          hoverBackground: installing ? undefined : theme.hover,
        }}
        onClick={installing ? undefined : onInstall}
      >
        {/* fixme: placeholder copy */}
        <Text style={{ fontSize: rem * 0.85, color: installing ? theme.disabled : theme.fg, wrap: false, selectable: false }}>
          {installing ? "Installing..." : engine.state === "failed" ? "Try again" : "Install add-on"}
        </Text>
      </Box>
    </Box>
  );
}

function App() {
  const [engine, setEngine] = useState(currentEngine);
  const [selected, setSelected] = useState(0);
  const theme = makeTheme(useTerminalColors());
  const rem = root.info.basePx;

  async function install() {
    setEngine({ state: "installing" });
    setEngine(await installEngine());
  }

  return (
    <Box style={{ width: "100%", height: "100%", background: theme.bg }}>
      <Box style={{ width: "32%", flexShrink: 0, flexDirection: "column", gap: rem * 0.2, padding: rem * 0.6, border: { right: [1, theme.hairline] } }}>
        {/* fixme: placeholder copy */}
        <Text style={{ fontSize: rem * 0.85, color: theme.muted, selectable: false }}>Saved links</Text>
        {links.map((url, index) => (
          <Box
            key={url}
            style={{
              padding: rem * 0.4,
              cornerRadius: rem * 0.3,
              background: index === selected ? theme.hover : undefined,
              hoverBackground: theme.hover,
            }}
            onClick={() => setSelected(index)}
          >
            <Text style={{ fontSize: rem * 0.8, color: index === selected ? theme.fg : theme.muted, wrap: false, ellipsis: true, maxWidth: "100%", selectable: false }}>
              {label(url)}
            </Text>
          </Box>
        ))}
      </Box>
      {engine.state === "ready" ? (
        <WebView
          key={links[selected]}
          src={links[selected]}
          style={{ flexGrow: 1, flexBasis: 0, height: "100%" }}
          onChange={(state) => root.setTitle(state.title || state.url)}
          onBrowserError={(error) => setEngine({ state: "failed", message: error.message })}
        />
      ) : (
        <AddOn engine={engine} onInstall={install} />
      )}
    </Box>
  );
}

root.render(<App />);
