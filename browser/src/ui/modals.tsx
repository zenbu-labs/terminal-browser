import { useLayoutEffect, useRef } from "react";
import { Box, Image, Input, Text } from "@zenbu-labs/pixel";
import type { NodeHandle, TextSpan } from "@zenbu-labs/pixel";
import { Icon } from "./icons";
import { mix } from "./theme";
import type { Theme } from "./theme";
import type { ChromeActions, ChromeLayout, KeywordView, NewTabView, PaletteView } from "./types";

export function Backdrop({
  layout,
  top = 0,
  area = { x: 0, y: top, width: layout.width, height: layout.height - top },
  onClose,
}: {
  layout: ChromeLayout;
  top?: number;
  area?: { x: number; y: number; width: number; height: number };
  onClose(): void;
}) {
  return (
    <Box
      style={{
        position: "absolute",
        inset: { top: area.y, left: area.x },
        width: area.width,
        height: area.height,
      }}
      onClick={onClose}
    />
  );
}


export function ModalCard({
  layout,
  theme,
  width,
  borderWidth = 1,
  backdropTop = 0,
  backdropArea,
  onClose,
  children,
}: {
  layout: ChromeLayout;
  theme: Theme;
  width: number;
  borderWidth?: number;
  backdropTop?: number;
  backdropArea?: { x: number; y: number; width: number; height: number };
  onClose(): void;
  children: React.ReactNode;
}) {
  return (
    <>
      <Backdrop layout={layout} top={backdropTop} area={backdropArea} onClose={onClose} />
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
  useLayoutEffect(() => {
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

function KeywordChip({ keyword, rem, theme }: { keyword: KeywordView; rem: number; theme: Theme }) {
  const icon = rem * 1.1;
  return (
    <Box
      style={{
        alignItems: "center",
        gap: rem * 0.4,
        padding: { left: rem * 0.45, right: rem * 0.6, top: rem * 0.15, bottom: rem * 0.15 },
        cornerRadius: rem * 0.4,
        background: mix(theme.overlay, theme.accent, 0.22),
        flexShrink: 0,
      }}
    >
      <KeywordIcon src={keyword.icon} size={icon} color={theme.muted} />
      <Text style={{ fontSize: rem * 1.1, color: theme.fg, wrap: false, selectable: false }}>{keyword.name}</Text>
    </Box>
  );
}

function KeywordIcon({ src, size, color }: { src: string | null; size: number; color: Theme["fg"] }) {
  const fallback = <Icon icon="puzzle" size={size} color={color} />;
  if (!src) return fallback;
  return <Image src={src} error={fallback} style={{ width: size, height: size, flexShrink: 0 }} />;
}

function descriptionSpans(runs: KeywordView["rows"][number]["runs"], selected: boolean, theme: Theme): TextSpan[] {
  let at = 0;
  return runs.map((run) => {
    const start = at;
    at += run.text.length;
    const color = run.styles.includes("url")
      ? theme.accent
      : run.styles.includes("dim")
        ? theme.disabled
        : selected || run.styles.includes("match")
          ? theme.fg
          : theme.muted;
    return { start, end: at, color, bold: run.styles.includes("match") };
  });
}

function KeywordRows({
  keyword,
  actions,
  rem,
  theme,
}: {
  keyword: KeywordView;
  actions: ChromeActions;
  rem: number;
  theme: Theme;
}) {
  if (keyword.rows.length === 0) return null;
  return (
    <Box style={{ flexDirection: "column", border: { top: [1, theme.hairline] } }}>
      {keyword.rows.map((row, i) => {
        const selected = i === keyword.index;
        return (
          <Box
            key={i}
            style={{
              height: rem * NEW_TAB_ROW,
              alignItems: "center",
              gap: rem * 0.8,
              padding: { left: rem * 1.1, right: rem * 1.1 },
              background: selected ? theme.hover : undefined,
              hoverBackground: theme.hover,
            }}
            onClick={() => actions.keywordPick(i)}
          >
            <KeywordIcon src={keyword.icon} size={rem * 1.05} color={theme.disabled} />
            <Text
              style={{
                flexGrow: 1,
                flexBasis: 0,
                flexShrink: 1,
                fontSize: rem * 1.2,
                color: selected ? theme.fg : theme.muted,
                wrap: false,
                selectable: false,
                overflow: "hidden",
              }}
              spans={descriptionSpans(row.runs, selected, theme)}
            >
              {row.runs.map((run) => run.text).join("")}
            </Text>
            {row.deletable && (
              <Box style={{ padding: rem * 0.2, hoverBackground: theme.hover, flexShrink: 0 }} onClick={() => actions.keywordRemove(i)}>
                <Icon icon="close" size={rem * 0.9} color={theme.muted} />
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

export function UrlCard({
  text,
  keyword,
  actions,
  layout,
  theme,
}: {
  text: string;
  keyword: KeywordView | null;
  actions: ChromeActions;
  layout: ChromeLayout;
  theme: Theme;
}) {
  const rem = layout.rem;
  const cardW = Math.min(rem * 38, layout.width - rem * 4);
  const input = useRef<NodeHandle | null>(null);
  useLayoutEffect(() => {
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
        {keyword ? <KeywordChip keyword={keyword} rem={rem} theme={theme} /> : <Icon icon="search" size={rem * 1.5} color={theme.muted} />}
        <Input
          key={keyword ? `keyword:${keyword.name}` : "url"}
          ref={input}
          autoFocus
          defaultValue={text}
          style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem * 1.35 }}
          caretColor={theme.accent}
          selectionColor={theme.selection}
          onChange={(next) => actions.urlInput(next)}
          onSubmit={(next) => actions.urlSubmit(next)}
        />
      </Box>
      {keyword && <KeywordRows keyword={keyword} actions={actions} rem={rem} theme={theme} />}
    </ModalCard>
  );
}

const NEW_TAB_ROW = 2.6;
const NEW_TAB_INPUT = 3.4;

export function newTabRowsFit(layout: ChromeLayout, most: number): number {
  const top = layout.toolbarHeight + layout.rem * 1.2;
  const room = layout.height - top - layout.rem * (NEW_TAB_INPUT + 1.2);
  return Math.max(1, Math.min(most, Math.floor(room / (layout.rem * NEW_TAB_ROW))));
}

export function NewTabCard({
  view,
  keyword,
  actions,
  layout,
  theme,
}: {
  view: NewTabView;
  keyword: KeywordView | null;
  actions: ChromeActions;
  layout: ChromeLayout;
  theme: Theme;
}) {
  const rem = layout.rem;
  const cardW = Math.min(rem * 38, layout.width - rem * 4);
  const rowH = rem * NEW_TAB_ROW;
  const charW = (size: number) => rem * size * 0.6;
  const fit = (text: string, chars: number) =>
    text.length > chars ? `${text.slice(0, Math.max(0, chars - 1)).trimEnd()}…` : text;
  const input = useRef<NodeHandle | null>(null);
  useLayoutEffect(() => {
    input.current?.focus();
  }, [view.browsing, keyword?.name]);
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
          height: rem * NEW_TAB_INPUT,
          alignItems: "center",
          gap: rem * 0.7,
          padding: { left: rem * 1.1, right: rem * 1.1 },
          border: !keyword && (view.results.length || view.empty) ? { bottom: [1, theme.hairline] } : undefined,
        }}
      >
        {keyword ? (
          <KeywordChip keyword={keyword} rem={rem} theme={theme} />
        ) : (
          <Icon icon={view.browsing ? "history" : "search"} size={rem * 1.5} color={theme.muted} />
        )}
        <Input
          key={keyword ? `keyword:${keyword.name}` : view.browsing ? "browsing" : "search"}
          ref={input}
          autoFocus
          defaultValue={view.query}
          style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem * 1.35 }}
          caretColor={theme.accent}
          selectionColor={theme.selection}
          onChange={(text) => actions.newTabQuery(text)}
        />
        {view.browsing && (
          <Text style={{ fontSize: rem * 0.95, color: theme.disabled, wrap: false, selectable: false, flexShrink: 0 }}>
            {NEW_TAB_COPY.browseHint}
          </Text>
        )}
      </Box>
      {keyword && <KeywordRows keyword={keyword} actions={actions} rem={rem} theme={theme} />}
      {!keyword && view.empty && (
        <Box style={{ height: rowH, alignItems: "center", padding: { left: rem * 1.1, right: rem * 1.1 } }}>
          <Text style={{ fontSize: rem * 1.1, color: theme.disabled, wrap: false, selectable: false }}>{view.empty}</Text>
        </Box>
      )}
      {!keyword && view.results.length > 0 && (
        <Box style={{ flexDirection: "column" }}>
          {view.results.map(({ text, detail, meta, favicon, icon }, i) => {
            const room = cardW - rem * 4.05 - (meta ? charW(1) * (meta.length + 2) : 0);
            const title = fit(text, Math.floor((detail ? room * 0.55 : room) / charW(1.2)));
            const rest = detail
              ? fit(detail, Math.floor((room - title.length * charW(1.2) - rem * 0.8) / charW(1)))
              : null;
            const selected = i === view.index;
            return (
              <Box
                key={`${i}:${icon}:${text}:${detail ?? ""}`}
                style={{
                  height: rowH,
                  alignItems: "center",
                  gap: rem * 0.8,
                  padding: { left: rem * 1.1, right: rem * 1.1 },
                  background: selected ? theme.hover : undefined,
                  hoverBackground: theme.hover,
                }}
                onClick={() => actions.newTabPick(i)}
              >
                {favicon ? (
                  <Image
                    src={favicon}
                    error={<Icon icon={icon} size={rem * 1.05} color={theme.disabled} />}
                    style={{ width: rem * 1.05, height: rem * 1.05, flexShrink: 0 }}
                  />
                ) : (
                  <Icon icon={icon} size={rem * 1.05} color={theme.disabled} />
                )}
                <Text
                  style={{
                    flexShrink: 1,
                    flexGrow: rest ? 0 : 1,
                    flexBasis: rest ? "auto" : 0,
                    fontSize: rem * 1.2,
                    color: selected ? theme.fg : theme.muted,
                    wrap: false,
                    selectable: false,
                    overflow: "hidden",
                  }}
                >
                  {title}
                </Text>
                {rest && (
                  <Text
                    style={{
                      flexGrow: 1,
                      flexBasis: 0,
                      flexShrink: 1,
                      fontSize: rem * 1,
                      color: theme.disabled,
                      wrap: false,
                      selectable: false,
                      overflow: "hidden",
                    }}
                  >
                    {rest}
                  </Text>
                )}
                {meta && (
                  <Text style={{ fontSize: rem * 1, color: theme.disabled, wrap: false, selectable: false, flexShrink: 0 }}>
                    {meta}
                  </Text>
                )}
              </Box>
            );
          })}
        </Box>
      )}
    </ModalCard>
  );
}

const NEW_TAB_COPY = { browseHint: "esc to go back" };
