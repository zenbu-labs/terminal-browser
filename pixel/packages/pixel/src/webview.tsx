import { readClipboard } from "./web/client";
import { browserHost } from "./web/provider";
import type { EngineStatus, Page as ViewHost } from "./web/page";
import {
  forwardRef,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { ReactNode } from "react";
import { ContextMenu } from "./context-menu";
import type { MenuItem } from "./context-menu";
import { debug } from "./debug";
import { DevtoolsDockPane } from "./devtools";
import { dividerFraction, splitForDevtools } from "./devtools-layout";
import type { Rect } from "./devtools-layout";
import { useNodeRect } from "./layout";
import { PopupCard } from "./popup";
import type { PopupView } from "./popup";
import { Box, Text, cancelable } from "./react";
import type {
  DragEvent,
  EngineKeyEvent,
  NodeHandle,
  PointerEvent,
  PointerShape,
  Style,
  SurfaceCapture,
  WheelEvent,
} from "./react";
import { RootContext, handleEntries, useRegistryColors, useTerminalVisible } from "./registry";
import type { ViewEntry } from "./registry";
import { SharedPage } from "./shared-page";
import type { PageSurfaces } from "./shared-page";
import { makeTheme } from "./theme";
import type {
  DownloadProgress,
  PermissionCheck,
  PermissionCheckAnswer,
  PermissionRequest,
} from "./web/browser-session";
import type { DialogAnswer, DialogRequest, DialogType } from "./web/dialogs";
import type { BrowserWindowOptions, OpenWindowDecision, OpenWindowPolicy } from "./web/host";
import type { ProxySetting } from "./web/browser-session";
import { PlacedTab, connectHandlers, createPageHost, tabPlace } from "./page";
import type { Page, PageHandlers } from "./page";
import { laidOutScript } from "./web/laid-out";
import { frameFits, frameSizeFor, initialWebViewState, renderScaleFor, snapToCssGrid } from "./web/types";
import type { DevtoolsDock, MediaCapture, SurfaceLayout, WebViewState } from "./web/types";
import type { SiteZoom, ZoomDirection } from "./web/zoom";
import { controllerOf } from "./extensions/create";
import type { Extensions } from "./extensions/create";
import type { ViewTab } from "./extensions/types";

export type {
  BrowserWindowOptions,
  DialogAnswer,
  DialogRequest,
  DialogType,
  DownloadProgress,
  OpenWindowDecision,
  OpenWindowPolicy,
  PermissionCheck,
  PermissionCheckAnswer,
  PermissionRequest,
  MediaCapture,
  WebViewState,
};

export interface WebViewProps extends PageHandlers {
  src: string;
  id?: string;
  placeholder?: ReactNode;
  /** Shows a page made with createPage() instead of making one. Unmounting leaves the page running. */
  page?: Page;
  style?: Style;
  preload?: string;
  partition?: string;
  persist?: boolean;
  clipboardRead?: boolean;
  navigationPrefix?: string;
  onExternalNavigation?(url: string): void;
  onBrowserError?(error: Error): void;
  proxy?: ProxySetting;
  browserWindowOptions?: BrowserWindowOptions;
  extensions?: Extensions;
  tab?: ViewTab;
  siteZoom?: SiteZoom;
  autoFocus?: boolean;
  passWheel?: boolean | ((event: WheelEvent) => boolean);
  devtools?: boolean | DevtoolsDock;
  hidden?: boolean;
  backgroundThrottling?: boolean;
  keepFrame?: boolean;
  onPointer?(event: PointerEvent): void;
  onContextMenu?(params: Electron.ContextMenuParams): void;
}

export interface WebViewHandle {
  readonly webContents: Electron.WebContents;
  executeJavaScript(source: string): Promise<unknown>;
  restartPainting(): void;
  readonly state: WebViewState;
  onChange(listener: (state: WebViewState) => void): () => void;
  loadURL(url: string): void;
  focus(): void;
  blur(): void;
  back(): void;
  forward(): void;
  reload(): void;
  zoom(direction: ZoomDirection): number;
  refreshZoom(): void;
  setAudioMuted(muted: boolean): void;
  find(text: string): void;
  findNext(forward: boolean): void;
  stopFind(): void;
  copySelection(): void;
  cdp(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  openDevtools(): void;
  closeDevtools(): void;
  closePopup(): void;
  requestClose(): Promise<boolean>;
  readonly recording: WebViewRecording;
}

export interface WebViewRecording {
  start(dir: string): SurfaceCapture;
  onFrame(listener: () => void): () => void;
  frameSize(): { width: number; height: number } | null;
  pinFrameRate(pinned: boolean): void;
  invalidate(): void;
}

interface MenuState {
  x: number;
  y: number;
  pageX: number;
  pageY: number;
  items: MenuItem[];
  linkURL: string;
  selectionText: string;
}

const DRAG_RESIZE_MS = 50;
const HIDDEN_RESIZE_MS = 150;

const COLLAPSED: Style = { position: "absolute", inset: { top: 0, left: 0 }, width: 0, height: 0 };

function placeholderStyle(style: Style | undefined): Style | null {
  if (style?.position !== "absolute") return null;
  const { position, inset, width, height, minWidth, maxWidth, maxHeight, aspectRatio, margin } = style;
  return { position, inset, width, height, minWidth, maxWidth, maxHeight, aspectRatio, margin, pointerEvents: "none" };
}

export const WebView = forwardRef<WebViewHandle, WebViewProps>(function WebView(props, ref) {
  return <PageView key={props.id} ref={ref} {...props} />;
});

const PageView = forwardRef<WebViewHandle, WebViewProps>(function PageView(props, ref) {
  const registry = useContext(RootContext);
  if (!registry) {
    throw new Error(
      "<WebView> has to be rendered by a root from pixel's createRoot()",
    );
  }
  const colors = useRegistryColors(registry);
  const terminalVisible = useTerminalVisible();
  const theme = useMemo(() => makeTheme(colors), [colors]);
  const hidden = !!props.hidden;
  const rem = registry.root.info.basePx;
  const scale = registry.displayScale;
  const boxRef = useRef<NodeHandle>(null);
  const rect = useNodeRect(boxRef, registry);

  const hostRef = useRef<ViewHost | null>(null);
  const surfaces = useRef<PageSurfaces | null>(null);
  const sharedRef = useRef<SharedPage | null>(null);
  const stateRef = useRef<WebViewState>(props.page?.state ?? initialWebViewState(props.src));
  const propsRef = useRef(props);
  propsRef.current = props;
  const dragging = useRef(false);
  const lastDragResize = useRef(0);
  const sized = useRef(false);
  const pendingInspect = useRef<{ x: number; y: number } | null>(null);
  const frameListeners = useRef(new Set<() => void>());
  const changeListeners = useRef(new Set<(state: WebViewState) => void>());

  const [showing, setShowing] = useState(true);
  const [fitted, setFitted] = useState(props.id == null || !!props.page);
  const [engine, setEngine] = useState<EngineStatus>("ready");
  const [popup, setPopup] = useState<PopupView | null>(null);
  const [pointerShapes, setPointerShapes] = useState<Record<"page" | "devtools" | "popup", PointerShape>>({
    page: "default",
    devtools: "default",
    popup: "default",
  });
  const [devtoolsOpen, setDevtoolsOpen] = useState(false);
  const [dock, setDock] = useState<DevtoolsDock>(
    typeof props.devtools === "string" ? props.devtools : "right",
  );
  const [fraction, setFraction] = useState(0.4);
  const [dividerEngaged, setDividerEngaged] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;

  const devtoolsEnabled =
    props.devtools === undefined ? process.env.NODE_ENV !== "production" : props.devtools !== false;

  const entry = useMemo<ViewEntry>(
    () => ({
      host: null,
      handle: null,
      windowId: null,
      devtoolsEnabled: false,
      externalDevtools: false,
      externalDevtoolsAction: null,
      externalDevtoolsCursor: null,
      toggleDevtools: () => { },
      handleKey: () => false,
      release: () => { },
    }),
    [],
  );
  entry.devtoolsEnabled = devtoolsEnabled;
  const ownPlace = useMemo(() => (props.page ? null : tabPlace(props)), []);
  const placed = useRef<PlacedTab | null>(null);
  entry.windowId = props.tab?.windowId ?? (props.page ?? sharedRef.current)?.placed.windowId ?? ownPlace?.windowId ?? null;
  const focusedWindow = useSyncExternalStore(registry.focusedWindow.subscribe, registry.focusedWindow.get, registry.focusedWindow.get);
  entry.toggleDevtools = () => {
    if (hostRef.current?.devtools) hostRef.current.closeDevtools();
    else setDevtoolsOpen(true);
  };
  entry.handleKey = (event: EngineKeyEvent) => {
    if (!menuRef.current || event.kind === "release") return false;
    setMenu(null);
    return event.key === "escape";
  };

  const inner: Rect | null = rect ? { x: 0, y: 0, width: rect.width, height: rect.height } : null;
  const dockOpen = devtoolsOpen && !entry.externalDevtools;
  const gap = Math.max(2, Math.round(rem * 0.25));
  const split = inner ? splitForDevtools(inner, dockOpen ? { dock, fraction } : null, gap) : null;
  const page = split
    ? { ...split.page, ...snapToCssGrid(split.page.width, split.page.height, scale) }
    : null;
  const devtoolsRect = split?.devtools
    ? { ...split.devtools, ...snapToCssGrid(split.devtools.width, split.devtools.height, scale) }
    : null;

  const pageRect = useRef(page);
  pageRect.current = page;
  const laidOut = useRef(true);
  const layoutAsked = useRef(0);
  const checkFit = () => {
    const shared = sharedRef.current;
    const target = pageRect.current;
    if (!shared || !hostRef.current || !target || !laidOut.current) return;
    if (frameFits(shared.host.frameSize(), { ...target, scale }, shared.renderScale)) setFitted(true);
  };
  const waitForLayout = (host: ViewHost, layout: SurfaceLayout) => {
    const shared = sharedRef.current;
    if (!shared || fitted) return;
    const asked = ++layoutAsked.current;
    laidOut.current = true;
    checkFit();
    if (!host.frameSize() || host.currentState.loading || frameFits(host.frameSize(), layout, shared.renderScale)) return;
    laidOut.current = false;
    const size = frameSizeFor(layout, shared.renderScale);
    void host.executeJavaScript(laidOutScript(size.width, size.height)).catch(() => {}).then(() => {
      if (asked !== layoutAsked.current || hostRef.current !== host) return;
      laidOut.current = true;
      host.restartPainting();
      host.invalidate();
    });
  };

  const keepFrame = () => dragging.current || propsRef.current.keepFrame !== false;

  const syncCursor = () => {
    const host = hostRef.current;
    setPointerShapes({
      page: host?.cursorShape ?? "default",
      devtools: host?.devtools?.cursorShape ?? "default",
      popup: host?.popup?.cursorShape ?? "default",
    });
    entry.externalDevtoolsCursor?.(host?.devtools?.cursorShape ?? "default");
  };

  const readPopup = (host: ViewHost): PopupView | null => {
    const top = host.popup;
    if (!top) return null;
    let hostName = "";
    try {
      hostName = new URL(top.state.url).host;
    } catch { }
    return {
      title: top.state.title,
      host: hostName,
      loading: top.state.loading,
      width: top.state.width,
      height: top.state.height,
    };
  };

  useLayoutEffect(() => {
    registry.register(entry);
    const initial = propsRef.current;
    const adopted = initial.page ?? null;
    const createSurfaces = (): PageSurfaces => ({
      page: registry.root.createSurface(),
      popup: registry.root.createSurface(),
      devtools: registry.root.createSurface(),
    });
    const rootLayout = () => ({ x: 0, y: 0, width: registry.root.info.width, height: registry.root.info.height, scale });
    const createHost = (latest: () => WebViewProps) => {
      const info = registry.root.info;
      debug("host created", { info: { width: info.width, height: info.height }, scale, url: initial.src });
      const partition = initial.partition ?? (initial.extensions ? controllerOf(initial.extensions).options.partition : undefined);
      return createPageHost(
        rootLayout(),
        {
          ...initial,
          background: registry.background(),
          zoomFactor: registry.pageZoom,
          siteZoom: initial.siteZoom ?? registry.siteZoom(partition ? `${initial.persist === false ? "memory" : "persist"}:${partition}` : ""),
        },
        ownPlace && { kind: "tab", tab: ownPlace },
        {
          theme: registry.theme(),
          navigationPrefix: initial.navigationPrefix,
          onExternalNavigation: url => latest().onExternalNavigation?.(url),
          onError: error => latest().onBrowserError?.(error),
        },
      );
    };
    const attach = (host: ViewHost, held: PageSurfaces) => {
      hostRef.current = host;
      surfaces.current = held;
      entry.host = host;
      stateRef.current = host.currentState;
      connectHandlers(host, () => propsRef.current, (state) => {
        debug("state", state);
        stateRef.current = state;
        for (const listener of changeListeners.current) listener(state);
      });
      setShowing(true);
      setEngine(host.engine ?? "ready");
      setPopup(readPopup(host));
      setDevtoolsOpen(!!host.devtools);
      host.onEngine = setEngine;
      host.onCursorChange = () => syncCursor();
      host.onPopupChange = () => {
        setPopup(readPopup(host));
        syncCursor();
      };
      host.onDevtoolsChange = () => {
        const open = !!host.devtools;
        if (!open) entry.externalDevtools = false;
        setDevtoolsOpen(open);
        syncCursor();
      };
      host.onDevtoolsAction = (action) => {
        if (entry.externalDevtools) {
          entry.externalDevtoolsAction?.(action);
          return;
        }
        if (action === "close") host.closeDevtools();
        else setDock(action === "dock-bottom" ? "bottom" : "right");
      };
      host.onContextMenu = (params) => {
        const custom = propsRef.current.onContextMenu;
        if (custom) custom(params);
        else openMenu(params);
      };
      host.onQuit = () => registry.quit(entry);
      host.onFrameSubmitted = () => {
        checkFit();
        for (const listener of frameListeners.current) listener();
      };
      syncCursor();
      propsRef.current.onChange?.(host.currentState);
      host.setVisible(!propsRef.current.hidden);
    };
    const detach = () => {
      if (entry.externalDevtools) {
        entry.externalDevtools = false;
        entry.host?.closeDevtools();
      }
      hostRef.current = null;
      surfaces.current = null;
      entry.host = null;
      setMenu(null);
      setShowing(false);
      setFitted(false);
      layoutAsked.current++;
    };

    if (initial.id != null && !adopted) {
      const id = initial.id;
      let shared = registry.sharedPages.get(id);
      if (!shared || shared.host.closed) {
        const latest = { props: () => propsRef.current };
        const host = createHost(() => latest.props());
        const held = createSurfaces();
        shared = new SharedPage(registry, id, host, new PlacedTab(host, ownPlace), held, renderScaleFor(rootLayout()), (props) => (latest.props = props));
        registry.sharedPages.set(id, shared);
        host.show({ page: held.page, popup: held.popup });
      }
      const page = shared;
      const view = { entry, props: () => propsRef.current, attach, detach };
      sharedRef.current = page;
      placed.current = page.placed;
      page.join(view);
      entry.release = () => page.leave(view);
    } else {
      const host = adopted?.host ?? createHost(() => propsRef.current);
      const held = createSurfaces();
      placed.current = adopted?.placed ?? new PlacedTab(host, ownPlace);
      host.show({ page: held.page, popup: held.popup });
      attach(host, held);
      if (adopted) {
        if (initial.hidden) host.blurContent();
        void host.setBackground(registry.background());
      }
      let released = false;
      entry.release = () => {
        if (released) return;
        released = true;
        if (adopted) adopted.leaveView();
        else {
          host.onClosed = null;
          host.stop();
        }
        held.popup.close();
        held.devtools.close();
      };
    }
    if (entry.host && registry.focused !== entry && !initial.hidden && (initial.autoFocus ?? registry.views.size === 1)) registry.focus(entry);
    return () => {
      const shown = hostRef.current;
      entry.release();
      registry.unregister(entry);
      if (shown && !shown.closed) placed.current?.update({ focused: false });
      placed.current = null;
      hostRef.current = null;
      sharedRef.current = null;
      entry.host = null;
      surfaces.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A zero rect means an ancestor is hidden; keep the page at its last size.
  const collapsed = rect != null && (rect.width <= 0 || rect.height <= 0);
  useEffect(() => {
    sharedRef.current?.settle();
  }, [hidden]);
  useEffect(() => {
    hostRef.current?.setVisible(!hidden && !collapsed);
    if ((hidden || collapsed) && registry.focused === entry) registry.blur(entry);
  }, [hidden, collapsed, showing]);

  const backgroundThrottling = props.backgroundThrottling !== false;
  useEffect(() => {
    hostRef.current?.setBackgroundThrottling(backgroundThrottling);
  }, [backgroundThrottling, showing]);

  useEffect(() => {
    hostRef.current?.setTerminalVisible(terminalVisible);
  }, [terminalVisible, showing]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !page || collapsed) return;
    const layout: SurfaceLayout = { ...page, scale };
    const resize = () => {
      debug("page resize", layout);
      sized.current = true;
      waitForLayout(host, layout);
      host.resize(layout, { keepFrame: keepFrame() });
    };
    if (!hidden || !sized.current) {
      resize();
      return;
    }
    const settled = setTimeout(resize, HIDDEN_RESIZE_MS);
    return () => clearTimeout(settled);
  }, [page?.x, page?.y, page?.width, page?.height, scale, hidden, showing]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !dockOpen || !devtoolsRect || hidden) return;
    const layout: SurfaceLayout = { ...devtoolsRect, scale };
    if (!host.devtools) {
      host.openDevtools(surfaces.current!.devtools, layout, dock);
      host.focusDevtools();
      const inspect = pendingInspect.current;
      if (inspect) {
        pendingInspect.current = null;
        host.inspect(inspect.x, inspect.y);
      }
      return;
    }
    host.devtools.resize(layout, { keepFrame: keepFrame() });
  }, [dockOpen, devtoolsRect?.x, devtoolsRect?.y, devtoolsRect?.width, devtoolsRect?.height, scale, showing]);

  useEffect(() => {
    hostRef.current?.devtools?.setDock(dock);
  }, [dock, showing]);

  const { tab } = props;
  useEffect(() => {
    if (!hostRef.current) return;
    placed.current?.update({ ...tab, focused: focusedWindow !== null && focusedWindow === entry.windowId });
  }, [tab?.id, tab?.windowId, tab?.index, tab?.active, focusedWindow, showing]);

  const firstSrc = useRef(true);
  useEffect(() => {
    if (firstSrc.current) {
      firstSrc.current = false;
      return;
    }
    hostRef.current?.navigate(props.src);
  }, [props.src]);

  const openMenu = async (params: Electron.ContextMenuParams) => {
    const host = hostRef.current;
    if (!host || host.popup) return;
    const canPaste = params.isEditable && (await readClipboard()).length > 0;
    const state = stateRef.current;
    const selectionText = params.selectionText.trim();
    const mac = process.platform === "darwin";
    const items: MenuItem[] = [
      { id: "back", label: "back", enabled: state.canGoBack, shortcut: "" },
      { id: "forward", label: "forward", enabled: state.canGoForward, shortcut: "" },
      { id: "reload", label: "reload", enabled: true, shortcut: "" },
    ];
    if (selectionText) {
      items.push({ id: "copy", label: "copy", enabled: true, shortcut: mac ? "cmd+c" : "ctrl+c" });
    }
    if (params.isEditable) {
      items.push({
        id: "paste",
        label: "paste",
        enabled: canPaste,
        shortcut: mac ? "cmd+v" : "ctrl+v",
      });
    }
    if (params.linkURL) {
      items.push({ id: "open-link", label: "open link", enabled: true, shortcut: "" });
      items.push({ id: "copy-link", label: "copy link address", enabled: true, shortcut: "" });
    }
    if (devtoolsEnabled) {
      items.push({ id: "inspect", label: "inspect", enabled: true, shortcut: "f12" });
      items.push({ id: "engine-devtools", label: "pixel devtools", enabled: true, shortcut: "" });
    }
    const pageRect = page ?? { x: 0, y: 0 };
    setMenu({
      x: pageRect.x + params.x * scale,
      y: pageRect.y + params.y * scale,
      pageX: params.x,
      pageY: params.y,
      items,
      linkURL: params.linkURL,
      selectionText,
    });
  };

  const runMenu = (id: string) => {
    const current = menuRef.current;
    setMenu(null);
    const host = hostRef.current;
    if (!current || !host) return;
    switch (id) {
      case "back":
        return host.back();
      case "forward":
        return host.forward();
      case "reload":
        return host.reload();
      case "copy":
        return registry.root.setClipboard(current.selectionText);
      case "paste":
        return readClipboard().then((text) => host.paste(text));
      case "open-link":
        return host.navigate(current.linkURL);
      case "copy-link":
        return registry.root.setClipboard(current.linkURL);
      case "engine-devtools":
        return registry.root.openDevtools();
      case "inspect":
        pendingInspect.current = { x: current.pageX, y: current.pageY };
        if (host.devtools) {
          pendingInspect.current = null;
          host.focusDevtools();
          host.inspect(current.pageX, current.pageY);
        } else {
          setDevtoolsOpen(true);
        }
        return;
    }
  };

  const onDividerDrag = (event: DragEvent) => {
    if (!rect || !page || !devtoolsRect) return;
    if (event.phase === "start") {
      dragging.current = true;
      setDividerEngaged(true);
      return;
    }
    if (event.phase === "end") {
      dragging.current = false;
      setDividerEngaged(false);
      return;
    }
    const now = Date.now();
    if (now - lastDragResize.current < DRAG_RESIZE_MS) return;
    lastDragResize.current = now;
    const absPage = { x: rect.x + page.x, y: rect.y + page.y, width: page.width, height: page.height };
    const absDevtools = {
      x: rect.x + devtoolsRect.x,
      y: rect.y + devtoolsRect.y,
      width: devtoolsRect.width,
      height: devtoolsRect.height,
      dock,
    };
    setFraction(dividerFraction(absPage, absDevtools, event.x, event.y));
  };

  useImperativeHandle(
    ref,
    () => {
      const openHost = () => hostRef.current ?? sharedRef.current?.host ?? null;
      const host = () => {
        const current = openHost();
        if (!current) {
          throw new Error("this WebView has already been unmounted]");
        }
        return current;
      };
      const handle: WebViewHandle = {
        get webContents() {
          const page = host();
          if (!browserHost || !(page instanceof browserHost.PageHost)) throw new Error("WebContents is only accessible in the browser host");
          return page.webContents;
        },
        executeJavaScript: source => host().executeJavaScript(source),
        restartPainting: () => host().restartPainting(),
        get state() {
          return sharedRef.current?.host.currentState ?? stateRef.current;
        },
        onChange: (listener) => {
          changeListeners.current.add(listener);
          return () => {
            changeListeners.current.delete(listener);
          };
        },
        loadURL: (url) => host().navigate(url),
        focus: () => {
          if (entry.host) registry.focus(entry);
        },
        blur: () => registry.blur(entry),
        back: () => host().back(),
        forward: () => host().forward(),
        reload: () => host().reload(),
        zoom: (direction) => {
          const factor = host().zoom(direction);
          // other views on the same site follow, as they do in Chromium
          registry.refreshZoom();
          return factor;
        },
        refreshZoom: () => host().refreshZoom(),
        setAudioMuted: (muted) => host().setAudioMuted(muted),
        find: (text) => host().find(text),
        findNext: (forward) => host().findNext(forward),
        stopFind: () => host().stopFind(),
        copySelection: () => registry.copySelection(entry),
        cdp: (method, params) => host().cdp(method, params),
        openDevtools: () => setDevtoolsOpen(true),
        closeDevtools: () => openHost()?.closeDevtools(),
        closePopup: () => openHost()?.popup?.close(),
        requestClose: () => openHost()?.requestClose() ?? Promise.resolve(true),
        recording: {
          start: (dir) => (surfaces.current ?? sharedRef.current!.surfaces).page.startCapture(dir),
          onFrame: (listener) => {
            frameListeners.current.add(listener);
            return () => {
              frameListeners.current.delete(listener);
            };
          },
          frameSize: () => openHost()?.frameSize() ?? null,
          pinFrameRate: (pinned) => host().pinFrameRate(pinned),
          invalidate: () => openHost()?.invalidate(),
        },
      };
      handleEntries.set(handle, entry);
      entry.handle = handle;
      return handle;
    },
    [registry, entry],
  );

  const popupView = (() => {
    if (!popup || !page) return null;
    const headerPx = Math.round(rem * 1.7);
    const maxW = Math.round(page.width * 0.94);
    const maxH = Math.round(page.height * 0.94) - headerPx;
    return {
      ...popup,
      width: Math.max(60, Math.min(Math.round(popup.width * scale), maxW)),
      height: Math.max(60, Math.min(Math.round(popup.height * scale), maxH)),
    };
  })();

  if (hidden) {
    const placeholder = placeholderStyle(props.style);
    return <Box ref={placeholder ? boxRef : undefined} style={placeholder ?? COLLAPSED} />;
  }

  if (!showing || (!fitted && engine === "ready")) {
    return (
      <Box ref={boxRef} style={{ ...props.style, overflow: "hidden" }}>
        {showing ? props.placeholder : null}
      </Box>
    );
  }

  return (
    <Box ref={boxRef} style={{ ...props.style, overflow: "hidden" }}>
      {page && (
        <Box
          surface={engine === "ready" ? surfaces.current?.page : undefined}
          style={{
            position: "absolute",
            inset: { top: page.y, left: page.x },
            width: page.width,
            height: page.height,
            cornerRadius: props.style?.cornerRadius,
            background: props.browserWindowOptions?.transparent ? undefined : theme.bg,
            opaque: !props.browserWindowOptions?.transparent,
            pointerShape: pointerShapes.page,
          }}
          onPointer={(event: PointerEvent) => {
            if (menuRef.current) {
              if (event.kind === "down") setMenu(null);
              if (event.kind !== "up") return;
            }
            registry.focus(entry);
            hostRef.current?.pointer(event);
            propsRef.current.onPointer?.(event);
          }}
          onWheel={
            props.passWheel === true
              ? undefined
              : cancelable((event: WheelEvent) => {
                  const pass = propsRef.current.passWheel;
                  if (typeof pass === "function" ? pass(event) : pass) return;
                  event.preventDefault();
                  registry.focus(entry);
                  hostRef.current?.wheel(event);
                })
          }
        >
          {engine !== "ready" && (
            <Box style={{ width: "100%", height: "100%", padding: rem, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ maxWidth: "100%", wrap: true, fontSize: rem * 0.85, color: engine === "downloading" ? theme.muted : theme.fg }}>
                {engine === "downloading" ? "Downloading browser engine..." : engine.message}
              </Text>
            </Box>
          )}
        </Box>
      )}
      {devtoolsRect && surfaces.current && (
        <DevtoolsDockPane
          rect={devtoolsRect}
          dock={dock}
          rem={rem}
          theme={theme}
          surface={surfaces.current.devtools}
          dividerEngaged={dividerEngaged}
          pointerShape={pointerShapes.devtools}
          onPointer={(event) => {
            const host = hostRef.current;
            if (!host?.devtools) return;
            registry.focus(entry, "devtools");
            host.devtools.input.pointer(event);
          }}
          onWheel={(event) => {
            const host = hostRef.current;
            if (!host?.devtools) return;
            registry.focus(entry, "devtools");
            host.devtools.input.wheel(event);
          }}
          onDividerDrag={onDividerDrag}
        />
      )}
      {popupView && page && surfaces.current && (
        <PopupCard
          view={popupView}
          page={page}
          rem={rem}
          theme={theme}
          surface={surfaces.current.popup}
          pointerShape={pointerShapes.popup}
          onPointer={(event) => {
            registry.focus(entry, "popup");
            hostRef.current?.popup?.input.pointer(event);
          }}
          onWheel={(event) => {
            registry.focus(entry, "popup");
            hostRef.current?.popup?.input.wheel(event);
          }}
          onClose={() => hostRef.current?.popup?.close()}
        />
      )}
      {menu && rect && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          bounds={{ width: rect.width, height: rect.height }}
          items={menu.items}
          rem={rem}
          theme={theme}
          onAction={runMenu}
          onClose={() => setMenu(null)}
        />
      )}
    </Box>
  );
});
