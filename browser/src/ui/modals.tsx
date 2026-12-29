import { useLayoutEffect, useRef } from "react";
import { Box, Image, Input, Text } from "@zenbu-labs/pixel";
import type { NodeHandle, Rgba, TextSpan } from "@zenbu-labs/pixel";
import { Icon } from "./icons";
import type { IconName } from "./icons";
import { mix } from "./theme";
import type { Theme } from "./theme";
import type { ChromeActions, ChromeLayout, KeywordView, NewTabView, PaletteView } from "./types";

export function Backdrop({
  layout,
  top = 0,
  area = { x: 0, y: top, width: layout.width, height: layout.height - top },
  background,
  onClose,
}: {
  layout: ChromeLayout;
  top?: number;
  area?: { x: number; y: number; width: number; height: number };
  background?: Rgba;
  onClose(): void;
}) {
  return (
    <Box
      style={{
        position: "absolute",
        inset: { top: area.y, left: area.x },
        width: area.width,
        height: area.height,
        background,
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
  stroke,
  theme,
}: {
  keyword: KeywordView;
  actions: ChromeActions;
  rem: number;
  stroke: number;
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
              gap: rem * FIELD_INSET - stroke,
              padding: { left: rem * FIELD_INSET, right: rem * FIELD_INSET },
              background: selected ? theme.hover : undefined,
              hoverBackground: theme.hover,
            }}
            onClick={() => actions.keywordPick(i)}
          >
            <KeywordIcon src={keyword.icon} size={rem * FIELD_ICON} color={theme.disabled} />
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

const ICON_BLEED = 0.2;

function TrimmedIcon({
  icon,
  size,
  color,
  weight,
}: {
  icon: IconName;
  size: number;
  color: Rgba;
  weight?: number;
}) {
  return (
    <Box style={{ width: size, height: size, flexShrink: 0 }}>
      <Box style={{ position: "absolute", inset: { top: -size * ICON_BLEED, left: -size * ICON_BLEED } }}>
        <Icon icon={icon} size={size * (1 + ICON_BLEED * 2)} color={color} weight={weight} />
      </Box>
    </Box>
  );
}

const FIELD_HEIGHT = 3.4;
const FIELD_ICON = 1.05;
const FIELD_INSET = (FIELD_HEIGHT - FIELD_ICON) / 2;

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
  const inset = rem * FIELD_INSET;
  const iconGap = inset - layout.stroke;
  const input = useRef<NodeHandle | null>(null);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.selectAll();
  }, []);
  return (
    <ModalCard layout={layout} theme={theme} width={cardW} borderWidth={layout.stroke} onClose={actions.urlEditCancel}>
      <Box
        style={{
          height: rem * FIELD_HEIGHT,
          alignItems: "center",
          gap: iconGap,
          padding: { left: inset, right: inset },
        }}
      >
        {keyword ? <KeywordChip keyword={keyword} rem={rem} theme={theme} /> : <TrimmedIcon icon="search" size={rem * FIELD_ICON} color={theme.muted} />}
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
      {keyword && <KeywordRows keyword={keyword} actions={actions} rem={rem} stroke={layout.stroke} theme={theme} />}
    </ModalCard>
  );
}

const NEW_TAB_ROW = 2.6;
const NEW_TAB_ROWS = 6;
const BROWSE_ROWS = 10;

function newTabRowsFit(layout: ChromeLayout, most: number): number {
  const top = layout.toolbarHeight + layout.rem * 1.2;
  const room = layout.height - top - layout.rem * (FIELD_HEIGHT + 1.2);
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
  const inset = rem * FIELD_INSET;
  const iconGap = inset - layout.stroke;
  const rowH = rem * NEW_TAB_ROW;
  const charW = (size: number) => rem * size * 0.6;
  const fit = (text: string, chars: number) =>
    text.length > chars ? `${text.slice(0, Math.max(0, chars - 1)).trimEnd()}…` : text;
  const input = useRef<NodeHandle | null>(null);
  useLayoutEffect(() => {
    input.current?.focus();
  }, [view.browsing, keyword?.name]);
  const list = useRef<NodeHandle | null>(null);
  const selectedRow = useRef<NodeHandle | null>(null);
  const visibleRows = newTabRowsFit(layout, view.browsing ? BROWSE_ROWS : NEW_TAB_ROWS);
  useLayoutEffect(() => {
    if (view.index < 0) list.current?.scrollTo(0);
  }, [view.index, view.query]);
  useLayoutEffect(() => {
    selectedRow.current?.scrollIntoView(false, true, "nearest");
  }, [view.index, view.query, visibleRows, rowH]);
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
          height: rem * FIELD_HEIGHT,
          alignItems: "center",
          gap: iconGap,
          padding: { left: inset, right: inset },
          border: !keyword && (view.results.length || view.empty) ? { bottom: [1, theme.hairline] } : undefined,
        }}
      >
        {keyword ? (
          <KeywordChip keyword={keyword} rem={rem} theme={theme} />
        ) : (
          <TrimmedIcon icon={view.browsing ? "history" : "search"} size={rem * FIELD_ICON} color={theme.muted} />
        )}
        <Input
          key={keyword ? `keyword:${keyword.name}` : `${view.browsing ? "browsing" : "search"}:${view.earlyKeys}`}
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
      {keyword && <KeywordRows keyword={keyword} actions={actions} rem={rem} stroke={layout.stroke} theme={theme} />}
      {!keyword && view.empty && (
        <Box style={{ height: rowH, alignItems: "center", padding: { left: inset, right: inset } }}>
          <Text style={{ fontSize: rem * 1.1, color: theme.disabled, wrap: false, selectable: false }}>{view.empty}</Text>
        </Box>
      )}
      {!keyword && view.results.length > 0 && (
        <Box
          ref={list}
          style={{
            flexDirection: "column",
            height: rowH * Math.min(view.results.length, visibleRows),
            overflow: "scroll",
          }}
        >
          {view.results.map(({ text, favicon, icon }, i) => {
            const iconSize = rem * FIELD_ICON;
            const fallback = icon && <TrimmedIcon icon={icon} size={iconSize} color={theme.disabled} weight={1.8} />;
            const iconRoom = favicon || icon ? iconSize + iconGap : 0;
            const room = cardW - inset * 2 - iconRoom;
            const title = fit(text, Math.floor(room / charW(1.2)));
            const selected = i === view.index;
            return (
              <Box
                key={`${i}:${icon}:${text}`}
                ref={selected ? selectedRow : undefined}
                style={{
                  height: rowH,
                  flexShrink: 0,
                  alignItems: "center",
                  gap: iconGap,
                  padding: { left: inset, right: inset },
                  background: selected ? theme.hover : undefined,
                  hoverBackground: theme.hover,
                }}
                onClick={() => actions.newTabPick(i)}
              >
                {favicon ? (
                  <Image
                    src={favicon}
                    error={fallback}
                    style={{ width: iconSize, height: iconSize, flexShrink: 0 }}
                  />
                ) : (
                  fallback
                )}
                <Text
                  style={{
                    flexShrink: 1,
                    flexGrow: 1,
                    flexBasis: 0,
                    fontSize: rem * 1.2,
                    color: selected ? theme.fg : theme.muted,
                    wrap: false,
                    selectable: false,
                    overflow: "hidden",
                  }}
                >
                  {title}
                </Text>
              </Box>
            );
          })}
        </Box>
      )}
    </ModalCard>
  );
}

const NEW_TAB_COPY = { browseHint: "esc to go back" };
