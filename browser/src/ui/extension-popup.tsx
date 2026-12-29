import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { Box, ExtensionView, Text, WebView, useRect } from "@zenbu-labs/pixel";
import type { DragEvent, ExtensionPage, Extensions, NodeHandle, PopupLayout, Rgba, WebViewHandle } from "@zenbu-labs/pixel";
import { alignToAnchor, useAnchor } from "./anchor";
import { Icon } from "./icons";
import { popupWindowHeading } from "./surface-origin";
import type { SurfaceHeading } from "./surface-origin";
import { mix } from "./theme";
import type { Theme } from "./theme";
import type { ExtensionActions, PopupWindowView } from "./extension-types";
import type { ChromeLayout } from "./types";

const DEFAULT_WINDOW = { width: 420, height: 560 };
const WHITE_PAGE = { transparent: true, backgroundColor: "#ffffff" };

function pageInset(radius: number, scale: number): number {
  const cornerCss = Math.ceil((radius / scale) * (1 - Math.SQRT1_2)) + 1;
  return Math.ceil(cornerCss * scale);
}

export function hairline(theme: Theme): Rgba {
  const [r, g, b] = theme.overlay;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128 ? [255, 255, 255, 20] : [0, 0, 0, 31];
}

export const ignoreContextMenu = () => {};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function Shadow({
  x,
  y,
  width,
  height,
  radius,
  rem,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  rem: number;
}) {
  const layers = [0.8, 0.62, 0.47, 0.34, 0.23, 0.14, 0.07].map((step) => ({
    spread: rem * step,
    drop: rem * (0.12 + step * 0.35),
    alpha: 7,
  }));
  return (
    <>
      {layers.map((layer) => (
        <Box
          key={layer.spread}
          style={{
            position: "absolute",
            inset: { top: Math.round(y - layer.spread + layer.drop), left: Math.round(x - layer.spread) },
            width: Math.round(width + layer.spread * 2),
            height: Math.round(height + layer.spread * 2),
            cornerRadius: radius + layer.spread,
            background: [0, 0, 0, layer.alpha],
            pointerEvents: "none",
          }}
        />
      ))}
    </>
  );
}

const CLOSE_LINGER_MS = 80;

type PopupProps = {
  extensions: Extensions;
  anchor: RefObject<NodeHandle | null>;
  chrome: RefObject<NodeHandle | null>;
  iconToggles: boolean;
  scale: number;
  layout: ChromeLayout;
  theme: Theme;
  actions: ExtensionActions;
};

export function ActionPopups({ popup, ...props }: PopupProps & { popup: ExtensionPage | null }) {
  const [leaving, setLeaving] = useState<ExtensionPage | null>(null);
  const previous = useRef(popup);
  if (previous.current && previous.current.key !== popup?.key && leaving?.key !== previous.current.key) {
    setLeaving(previous.current);
  }
  previous.current = popup;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(null), CLOSE_LINGER_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  return (
    <>
      {leaving && <ActionPopup key={leaving.key} popup={leaving} closing {...props} />}
      {popup && <ActionPopup key={popup.key} popup={popup} closing={false} {...props} />}
    </>
  );
}

function ActionPopup({
  popup,
  closing,
  extensions,
  anchor,
  chrome,
  iconToggles,
  scale,
  layout,
  theme,
  actions,
}: PopupProps & { popup: ExtensionPage; closing: boolean }) {
  const rem = layout.rem;
  const button = useAnchor(anchor, chrome);
  const icon = useRect(anchor);
  const onIcon = ({ x, y }: { x: number; y: number }) =>
    iconToggles && !!icon && x >= icon.x && y >= icon.y && x <= icon.x + icon.width && y <= icon.y + icon.height;
  const [page, setPage] = useState<PopupLayout>({ width: 0, height: 0, visible: false });
  const margin = Math.round(rem * 0.4);
  const radius = Math.round(rem * 0.6);
  const inset = pageInset(radius, scale);
  const top = Math.round((button ? button.bottom : layout.toolbarHeight) + rem * 0.2);
  const visible = page.visible && !closing;
  const cardWidth = page.width + inset * 2;
  const cardHeight = page.height + inset * 2;
  const left = button ? alignToAnchor(button, cardWidth, layout.width, margin) : margin;
  return (
    <>
      {visible && <Shadow x={left} y={top} width={cardWidth} height={cardHeight} radius={radius} rem={rem} />}
      <Box
        style={{
          position: "absolute",
          inset: { top, left },
          width: visible ? cardWidth : 0,
          height: visible ? cardHeight : 0,
          cornerRadius: radius,
          border: { width: inset, color: theme.overlay },
          overflow: "hidden",
        }}
        onClickOutside={(event) => {
          if (!closing && !onIcon(event)) actions.popupClose();
        }}
      >
        <ExtensionView
          extensions={extensions}
          page={popup}
          hidden={!button}
          maxSize={{ width: layout.width - margin * 2 - inset * 2, height: layout.height - top - margin - inset * 2 }}
          onLayout={setPage}
          onOpenWindow={actions.openWindow}
          style={{ position: "absolute", inset: { top: inset, left: inset } }}
        />
      </Box>
      {visible && <Outline x={left} y={top} width={cardWidth} height={cardHeight} radius={radius} theme={theme} />}
    </>
  );
}

function Outline({
  x,
  y,
  width,
  height,
  radius,
  theme,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  theme: Theme;
}) {
  return (
    <Box
      style={{
        position: "absolute",
        inset: { top: y, left: x },
        width,
        height,
        cornerRadius: radius,
        border: { width: 1, color: hairline(theme) },
        pointerEvents: "none",
      }}
    />
  );
}

export function PopupWindows({
  extensions,
  windows,
  scale,
  layout,
  theme,
  actions,
}: {
  extensions: Extensions;
  windows: PopupWindowView[];
  scale: number;
  layout: ChromeLayout;
  theme: Theme;
  actions: ExtensionActions;
}) {
  return (
    <>
      {windows.map((entry, index) => (
        <PopupWindow
          key={entry.id}
          extensions={extensions}
          entry={entry}
          cascade={index}
          scale={scale}
          layout={layout}
          theme={theme}
          actions={actions}
        />
      ))}
    </>
  );
}

export function HeadingText({ heading, fontSize, theme }: { heading: SurfaceHeading; fontSize: number; theme: Theme }) {
  const text = { fontSize, wrap: false, ellipsis: true, selectable: false } as const;
  if (heading.kind === "text") {
    return <Text style={{ ...text, flexGrow: 1, flexBasis: 0 }}>{heading.text}</Text>;
  }
  const { before, domain, after } = heading.location;
  return (
    <Box style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, alignItems: "center" }}>
      {before && <Text style={{ ...text, flexShrink: 1, minWidth: 0, color: theme.muted }}>{before}</Text>}
      <Text style={{ ...text, flexShrink: 0, color: theme.fg }}>{domain}</Text>
      {after && <Text style={{ ...text, flexShrink: 1000, minWidth: 0, color: theme.muted }}>{after}</Text>}
    </Box>
  );
}

function PopupWindow({
  extensions,
  entry,
  cascade,
  scale,
  layout,
  theme,
  actions,
}: {
  extensions: Extensions;
  entry: PopupWindowView;
  cascade: number;
  scale: number;
  layout: ChromeLayout;
  theme: Theme;
  actions: ExtensionActions;
}) {
  const rem = layout.rem;
  const view = useRef<WebViewHandle>(null);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState(entry.url);
  const [moved, setMoved] = useState<{ x: number; y: number } | null>(null);
  const grab = useRef({ dx: 0, dy: 0 });
  useEffect(() => {
    if (entry.focused) view.current?.focus();
  }, [entry.focused]);
  const page = layout.page;
  const headerH = Math.round(rem * 1.7);
  const radius = Math.round(rem * 0.5);
  const inset = pageInset(radius, scale);
  const pageWidth = Math.min(Math.round((entry.width ?? DEFAULT_WINDOW.width) * scale), Math.round(page.width * 0.94) - inset * 2);
  const bodyH = Math.min(Math.round((entry.height ?? DEFAULT_WINDOW.height) * scale), Math.round(page.height * 0.94) - headerH - inset);
  const width = pageWidth + inset * 2;
  const cardH = headerH + bodyH + inset;
  const offset = Math.round(cascade * rem * 1.5);
  const centered = {
    x: page.x + Math.round((page.width - width) / 2) + offset,
    y: page.y + Math.max(Math.round(rem * 0.5), Math.round((page.height - cardH) / 2)) + offset,
  };
  const at = moved ?? centered;
  const left = clamp(at.x, 0, layout.width - width);
  const top = clamp(at.y, layout.toolbarHeight, Math.max(layout.toolbarHeight, layout.height - cardH));
  const drag = (event: DragEvent) => {
    if (event.phase === "start") grab.current = { dx: event.x - left, dy: event.y - top };
    else setMoved({ x: event.x - grab.current.dx, y: event.y - grab.current.dy });
  };
  return (
    <>
      <Shadow x={left} y={top} width={width} height={cardH} radius={radius} rem={rem} />
      <Box
        style={{
          position: "absolute",
          inset: { top, left },
          width,
          height: cardH,
          flexDirection: "column",
          cornerRadius: radius,
          background: theme.overlay,
          overflow: "hidden",
        }}
      >
        <Box
          style={{
            height: headerH,
            flexShrink: 0,
            alignItems: "center",
            gap: rem * 0.5,
            padding: { left: rem * 0.65, right: rem * 0.35 },
            cornerRadius: { topLeft: radius, topRight: radius, bottomLeft: 0, bottomRight: 0 },
            background: mix(theme.overlay, theme.fg, 0.06),
            border: { bottom: [1, theme.hairline] },
          }}
          onDrag={drag}
        >
          <HeadingText heading={popupWindowHeading(url, title, entry)} fontSize={rem * 0.78} theme={theme} />
          <Box
            style={{
              width: rem * 1.15,
              height: rem * 1.15,
              alignItems: "center",
              justifyContent: "center",
              cornerRadius: rem * 0.3,
              hoverBackground: theme.hover,
              flexShrink: 0,
            }}
            onClick={() => actions.popupWindowClose(entry.id)}
          >
            <Icon icon="close" size={rem * 0.8} color={theme.muted} />
          </Box>
        </Box>
        <WebView
          ref={view}
          src={entry.url}
          extensions={extensions}
          tab={{ id: entry.id, windowId: entry.id, index: 0, active: true }}
          autoFocus={entry.focused}
          devtools={false}
          browserWindowOptions={WHITE_PAGE}
          style={{ width: pageWidth, height: bodyH, margin: { left: inset }, flexShrink: 0 }}
          onOpenWindow={actions.openWindow}
          onContextMenu={ignoreContextMenu}
          onChange={(state) => {
            setTitle(state.title);
            setUrl(state.url);
          }}
          onPointer={(event) => {
            if (event.kind === "down") actions.popupWindowFocus(entry.id);
          }}
          onClose={() => actions.popupWindowClose(entry.id)}
        />
      </Box>
      <Outline x={left} y={top} width={width} height={cardH} radius={radius} theme={theme} />
    </>
  );
}
