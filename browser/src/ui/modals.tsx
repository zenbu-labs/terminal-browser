import { useEffect, useRef } from "react";
import { Box, Input, Text } from "@zenbu-labs/pixel";
import type { NodeHandle } from "@zenbu-labs/pixel";
import type { WebViewState } from "@zenbu-labs/pixel";
import { Icon } from "./icons";
import type { Theme } from "./theme";
import type { ChromeActions, ChromeLayout, NewTabView, PaletteView } from "./types";

const NEWLINE = /[\r\n]/;

function dropNewlines(input: NodeHandle | null, text: string): string {
  const first = text.search(NEWLINE);
  if (first < 0) return text;
  let last = text.length;
  while (!NEWLINE.test(text[last - 1])) last--;
  const kept = text.slice(first, last).replace(/[\r\n]+/g, "");
  input?.splice(Buffer.byteLength(text.slice(0, first)), Buffer.byteLength(text.slice(0, last)), kept);
  return text.slice(0, first) + kept + text.slice(last);
}

export function Backdrop({
  layout,
  top = 0,
  onClose,
}: {
  layout: ChromeLayout;
  top?: number;
  onClose(): void;
}) {
  return (
    <Box
      style={{
        position: "absolute",
        inset: { top, left: 0 },
        width: layout.width,
        height: layout.height - top,
      }}
      onClick={onClose}
    />
  );
}


function lastRowRadius(last: boolean, rem: number, border = 1) {
  if (!last) return undefined;
  const radius = Math.max(2, rem * 0.55 - border);
  return { topLeft: 0, topRight: 0, bottomLeft: radius, bottomRight: radius };
}

function ModalCard({
  layout,
  theme,
  width,
  borderWidth = 1,
  backdropTop = 0,
  onClose,
  children,
}: {
  layout: ChromeLayout;
  theme: Theme;
  width: number;
  borderWidth?: number;
  backdropTop?: number;
  onClose(): void;
  children: React.ReactNode;
}) {
  return (
    <>
      <Backdrop layout={layout} top={backdropTop} onClose={onClose} />
      <Box
        style={{
          position: "absolute",
          inset: {
            top: Math.round(layout.toolbarHeight + layout.rem * 1.2),
            left: Math.round((layout.width - width) / 2),
          },
          width: Math.round(width),
          flexDirection: "column",
          background: theme.overlay,
          cornerRadius: layout.rem * 0.55,
          border: { width: borderWidth, color: theme.fieldBorder },
          overflow: "hidden",
        }}
        onClick={() => {}}
      >
        {children}
      </Box>
    </>
  );
}

export function PaletteCard({
  view,
  actions,
  layout,
  theme,
}: {
  view: PaletteView;
  actions: ChromeActions;
  layout: ChromeLayout;
  theme: Theme;
}) {
  const rem = layout.rem;
  const cardW = Math.min(rem * 26, layout.width - rem * 4);
  const rowH = rem * 2;
  const input = useRef<NodeHandle | null>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  return (
    <ModalCard layout={layout} theme={theme} width={cardW} onClose={actions.paletteClose}>
      <Box
        style={{
          height: rem * 2.4,
          alignItems: "center",
          padding: { left: rem * 0.85, right: rem * 0.85 },
          border: { bottom: [1, theme.hairline] },
        }}
      >
        <Input
          ref={input}
          autoFocus
          style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem }}
          caretColor={theme.accent}
          selectionColor={theme.selection}
          onChange={(text) => actions.paletteQuery(text)}
        />
      </Box>
      <Box style={{ flexDirection: "column" }}>
        {view.items.length === 0 && (
          <Text
            style={{
              padding: { left: rem * 0.85, top: rem * 0.35, bottom: rem * 0.35 },
              fontSize: rem * 0.92,
              color: theme.muted,
              selectable: false,
            }}
          >
            No matching actions
          </Text>
        )}
        {view.items.map((item, i) => (
          <Box
            key={item.id}
            style={{
              height: rowH,
              alignItems: "center",
              gap: rem * 0.55,
              padding: { left: rem * 0.85, right: rem * 0.85 },
              background: i === view.index ? theme.hover : undefined,
              hoverBackground: theme.hover,
              cornerRadius: lastRowRadius(i === view.items.length - 1, rem),
            }}
            onClick={() => actions.paletteRun(i)}
          >
            <Text
              style={{
                flexGrow: 1,
                flexBasis: 0,
                fontSize: rem * 0.95,
                wrap: false,
                selectable: false,
              }}
            >
              {item.label}
            </Text>
            <Text
              style={{ fontSize: rem * 0.82, color: theme.muted, wrap: false, selectable: false }}
            >
              {item.shortcut}
            </Text>
          </Box>
        ))}
      </Box>
    </ModalCard>
  );
}

export function UrlCard({
  state,
  actions,
  layout,
  theme,
}: {
  state: WebViewState;
  actions: ChromeActions;
  layout: ChromeLayout;
  theme: Theme;
}) {
  const rem = layout.rem;
  const cardW = Math.min(rem * 38, layout.width - rem * 4);
  const input = useRef<NodeHandle | null>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.selectAll();
  }, []);
  return (
    <ModalCard layout={layout} theme={theme} width={cardW} borderWidth={layout.stroke} onClose={actions.urlEditCancel}>
      <Box
        style={{
          height: rem * 3.4,
          alignItems: "center",
          gap: rem * 0.7,
          padding: { left: rem * 1.1, right: rem * 1.1 },
        }}
      >
        <Icon icon="search" size={rem * 1.5} color={theme.muted} />
        <Input
          ref={input}
          autoFocus
          defaultValue={state.url === "about:blank" ? "" : state.url}
          style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem * 1.35 }}
          caretColor={theme.accent}
          selectionColor={theme.selection}
          onChange={(text) => dropNewlines(input.current, text)}
          onSubmit={(text) => actions.urlSubmit(text)}
        />
      </Box>
    </ModalCard>
  );
}

export function NewTabCard({
  view,
  actions,
  layout,
  theme,
}: {
  view: NewTabView;
  actions: ChromeActions;
  layout: ChromeLayout;
  theme: Theme;
}) {
  const rem = layout.rem;
  const cardW = Math.min(rem * 38, layout.width - rem * 4);
  const rowH = rem * 2.6;
  const input = useRef<NodeHandle | null>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  return (
    <ModalCard
      layout={layout}
      theme={theme}
      width={cardW}
      borderWidth={layout.stroke}
      backdropTop={view.noTabs ? layout.toolbarHeight : 0}
      onClose={actions.newTabCancel}
    >
      <Box
        style={{
          height: rem * 3.4,
          alignItems: "center",
          gap: rem * 0.7,
          padding: { left: rem * 1.1, right: rem * 1.1 },
          border: view.suggestions.length ? { bottom: [1, theme.hairline] } : undefined,
        }}
      >
        <Icon icon="search" size={rem * 1.5} color={theme.muted} />
        <Input
          ref={input}
          autoFocus
          style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem * 1.35 }}
          caretColor={theme.accent}
          selectionColor={theme.selection}
          onChange={(text) => actions.newTabQuery(dropNewlines(input.current, text))}
        />
      </Box>
      {view.suggestions.length > 0 && (
        <Box style={{ flexDirection: "column" }}>
          {view.suggestions.map((suggestion, i) => {
            const text = suggestion.kind === "app" ? suggestion.name : suggestion.text;
            const maxChars = Math.floor((cardW - rem * 4.05) / (rem * 1.2 * 0.6));
            const shown =
              text.length > maxChars
                ? `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
                : text;
            return (
              <Box
                key={suggestion.kind === "app" ? `app:${suggestion.id}` : `${i}:${text}`}
                style={{
                  height: rowH,
                  alignItems: "center",
                  gap: rem * 0.8,
                  padding: { left: rem * 1.1, right: rem * 1.1 },
                  background: i === view.index ? theme.hover : undefined,
                  hoverBackground: theme.hover,
                  cornerRadius: lastRowRadius(i === view.suggestions.length - 1, rem, layout.stroke),
                }}
                onClick={() => actions.newTabPick(i)}
              >
                <Icon
                  icon={suggestion.kind === "app" ? "terminal" : "search"}
                  size={rem * 1.05}
                  color={theme.disabled}
                />
                <Text
                  style={{
                    flexGrow: 1,
                    flexBasis: 0,
                    flexShrink: 1,
                    fontSize: rem * 1.2,
                    color: i === view.index ? theme.fg : theme.muted,
                    wrap: false,
                    selectable: false,
                    overflow: "hidden",
                  }}
                >
                  {shown}
                </Text>
              </Box>
            );
          })}
        </Box>
      )}
    </ModalCard>
  );
}

