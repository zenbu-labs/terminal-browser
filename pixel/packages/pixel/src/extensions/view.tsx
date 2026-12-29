import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";

import { Page } from "../page";
import { RootContext } from "../registry";
import type { OpenWindowPolicy } from "../web/policy";
import type { WebViewState } from "../web/types";
import type { Style } from "../react";
import { WebView } from "../webview";
import type { WebViewHandle } from "../webview";
import { controllerOf } from "./create";
import type { ExtensionController, Extensions } from "./create";
import type { ExtensionAction, ExtensionPage, TabId } from "./types";

type Size = { width: number; height: number };

const POPUP_MIN: Size = { width: 25, height: 25 };
const POPUP_MAX: Size = { width: 800, height: 600 };
const PANEL_SIZE: Size = { width: 360, height: 600 };
const NEVER_PAINTED_MS = 2000;
const REPAINT_MS = 150;
const WHITE_PAGE = { transparent: true, backgroundColor: "#ffffff" };
const POPUP_WINDOW = { ...WHITE_PAGE, webPreferences: { enablePreferredSizeMode: true } };

const ignoreContextMenu = () => {};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export interface PopupLayout extends Size {
  visible: boolean;
}

export interface ExtensionViewProps {
  extensions: Extensions;
  page: ExtensionPage;
  style?: Style;
  hidden?: boolean;
  maxSize?: Size;
  onLayout?(layout: PopupLayout): void;
  onOpenWindow?: OpenWindowPolicy;
  onChange?(state: WebViewState): void;
}

export function useExtensionActions(extensions: Extensions, tabId: TabId | null): ExtensionAction[] {
  const controller = controllerOf(extensions);
  const version = useSyncExternalStore(
    (listener) => controller.onChange(listener),
    () => controller.version,
    () => controller.version,
  );
  return useMemo(() => controller.actions(tabId), [controller, tabId, version]);
}

export function ExtensionView(props: ExtensionViewProps) {
  return props.page.kind === "popup" ? <Popup key={props.page.key} {...props} /> : <SidePanel key={props.page.key} {...props} />;
}

function useZoom(): number {
  const registry = useContext(RootContext);
  // fixme: placeholder copy
  if (!registry) throw new Error("<ExtensionView> has to be rendered by a root from pixel's createRoot()");
  return registry.pageZoom;
}

function useScale(): number {
  return useContext(RootContext)!.displayScale;
}

function useHeldPage(open: () => { page: Page; release(): void }): Page | null {
  const [page, setPage] = useState<Page | null>(null);
  useLayoutEffect(() => {
    const held = open();
    setPage(held.page);
    return held.release;
  }, []);
  return page;
}

function useNavigation(page: Page | null, url: string) {
  const opened = useRef(url);
  useEffect(() => {
    if (!page || opened.current === url) return;
    opened.current = url;
    page.loadURL(url);
  }, [page, url]);
}

function frameMatches(handle: WebViewHandle, size: Size): boolean {
  const frame = handle.recording.frameSize();
  return !!frame && Math.abs(frame.width - size.width) <= 1 && Math.abs(frame.height - size.height) <= 1;
}

function useFrameOfSize(view: RefObject<WebViewHandle | null>, wanted: boolean, size: Size, arrived: () => void) {
  useEffect(() => {
    const handle = view.current;
    if (!wanted || !handle) return;
    if (frameMatches(handle, size)) {
      arrived();
      return;
    }
    const stop = handle.recording.onFrame(() => {
      if (frameMatches(handle, size)) arrived();
    });
    handle.recording.invalidate();
    const fallback = setTimeout(arrived, NEVER_PAINTED_MS);
    return () => {
      stop();
      clearTimeout(fallback);
    };
  }, [wanted, size.width, size.height]);
}

function Popup({ extensions, page, style, hidden, maxSize, onLayout, onOpenWindow, onChange }: ExtensionViewProps) {
  const controller = controllerOf(extensions);
  const zoomFactor = useZoom();
  const scale = useScale();
  const view = useRef<WebViewHandle>(null);
  const held = useHeldPage(() => {
    const opened = new Page(
      { extensions, src: page.url, size: POPUP_MAX, scale, zoomFactor, browserWindowOptions: POPUP_WINDOW },
      page.key,
    );
    return {
      page: opened,
      release() {
        controller.surfaceClosed(page.key);
        opened.close();
      },
    };
  });
  useNavigation(held, page.url);
  const measured = useSyncExternalStore(controller.onSurfaceChange, () => controller.surfaceState(page.key), () => null);
  const side = (css: number, min: number, max: number, room: number | undefined) =>
    Math.ceil(Math.min(clamp(css, min, max), room === undefined ? max : Math.max(1, Math.floor(room / scale))) * scale);
  const size = {
    width: side(measured?.width ?? 0, POPUP_MIN.width, POPUP_MAX.width, maxSize?.width),
    height: side(measured?.height ?? 0, POPUP_MIN.height, POPUP_MAX.height, maxSize?.height),
  };
  const [shown, setShown] = useState<Size | null>(null);
  const settled = shown !== null && shown.width === size.width && shown.height === size.height;
  useFrameOfSize(view, measured?.hasContent === true && !settled, size, () => setShown(size));
  const visible = shown !== null && !hidden;
  const layout = {
    width: Math.min(shown?.width ?? size.width, size.width),
    height: Math.min(shown?.height ?? size.height, size.height),
    visible,
  };
  useEffect(() => onLayout?.(layout), [layout.width, layout.height, visible]);
  useEffect(() => {
    if (visible) view.current?.focus();
  }, [visible]);
  if (!held) return null;
  return (
    <WebView
      ref={view}
      src={page.url}
      page={held}
      hidden={measured === null || hidden}
      autoFocus={false}
      devtools={false}
      browserWindowOptions={POPUP_WINDOW}
      onOpenWindow={onOpenWindow}
      onChange={onChange}
      onContextMenu={ignoreContextMenu}
      style={{ ...style, width: size.width, height: size.height }}
    />
  );
}

function openPanel(controller: ExtensionController, extensions: Extensions, page: ExtensionPage, scale: number, zoomFactor: number): Page {
  const { panels } = controller;
  const existing = panels.pages.get(page.key);
  if (existing && !existing.host.closed) return existing;
  const opened = new Page({ extensions, src: page.url, size: PANEL_SIZE, scale, zoomFactor }, page.key);
  panels.pages.set(page.key, opened);
  panels.onDispose.set(page.key, () => {
    panels.onDispose.delete(page.key);
    panels.pages.delete(page.key);
    opened.close();
  });
  return opened;
}

function SidePanel({ extensions, page, style, hidden, onOpenWindow, onChange }: ExtensionViewProps) {
  const controller = controllerOf(extensions);
  const { panels } = controller;
  const zoomFactor = useZoom();
  const scale = useScale();
  const view = useRef<WebViewHandle>(null);
  const held = useHeldPage(() => {
    panels.mounted.add(page.key);
    return {
      page: openPanel(controller, extensions, page, scale, zoomFactor),
      release() {
        panels.mounted.delete(page.key);
        setImmediate(() => {
          if (!panels.mounted.has(page.key)) controller.surfaceClosed(page.key);
        });
      },
    };
  });
  useNavigation(held, page.url);
  useEffect(() => {
    if (!held) return;
    const focus = () => view.current?.focus();
    panels.onFocus.set(page.key, focus);
    if (panels.focusRequested.delete(page.key)) focus();
    return () => {
      if (panels.onFocus.get(page.key) === focus) panels.onFocus.delete(page.key);
    };
  }, [held]);
  useEffect(() => {
    if (!held || hidden) return;
    const timer = setTimeout(() => view.current?.recording.invalidate(), REPAINT_MS);
    return () => clearTimeout(timer);
  }, [held, hidden, style?.width, style?.height]);
  if (!held) return null;
  return (
    <WebView
      ref={view}
      src={page.url}
      page={held}
      hidden={hidden}
      autoFocus={false}
      devtools={false}
      onOpenWindow={onOpenWindow}
      onChange={onChange}
      onContextMenu={ignoreContextMenu}
      style={style}
    />
  );
}
