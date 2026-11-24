import path from "node:path";

import { installedBinding } from "./react/binding";
import { decideOpenWindow, memoryPartition, persistentPartition, unansweredDialog } from "./web/policy";
import { browserHost } from "./web/provider";
import type { Page as ViewHost } from "./web/page";
import { createPage as createHost, zoomPagesByHost, type Options } from "./web/client";
import type {
  DownloadProgress,
  PermissionCheck,
  PermissionCheckAnswer,
  PermissionRequest,
  ProxySetting,
} from "./web/browser-session";
import type { DialogAnswer, DialogRequest } from "./web/dialogs";
import type { BrowserWindowOptions, OpenWindowPolicy } from "./web/host";
import { deviceSize } from "./web/types";
import type { ScreenSize, SurfaceLayout, WebViewState } from "./web/types";
import type { ZoomDirection } from "./web/zoom";
import { controllerOf } from "./extensions/create";
import type { Extensions } from "./extensions/create";
import type { Placement, ViewPlace } from "./extensions/link";
import type { ViewTab } from "./extensions/types";

export interface PageHandlers {
  onChange?(state: WebViewState): void;
  onOpenWindow?: OpenWindowPolicy;
  onDownload?(progress: DownloadProgress): void;
  onPermissionRequest?(request: PermissionRequest): Promise<boolean>;
  onPermissionCheck?(check: PermissionCheck): PermissionCheckAnswer;
  onDialog?(request: DialogRequest): Promise<DialogAnswer>;
  onClose?(): void;
  onMessage?(channel: string, data: unknown): void;
}

interface PageSource {
  src: string;
  preload?: string;
  partition?: string;
  persist?: boolean;
  clipboardRead?: boolean;
  proxy?: ProxySetting;
  browserWindowOptions?: BrowserWindowOptions;
  extensions?: Extensions;
  tab?: ViewTab;
  forceZoom?: number;
}

let loneTabs = 0;

export function tabPlace(source: Pick<PageSource, "extensions" | "tab">): ViewPlace | null {
  if (!source.extensions) return null;
  const alone = `page:${loneTabs++}`;
  return { ...(source.tab ?? { id: alone, windowId: alone, index: 0, active: true }), focused: false };
}

export class PlacedTab {
  constructor(
    private readonly host: ViewHost,
    private place: ViewPlace | null,
  ) {}

  get windowId() {
    return this.place?.windowId ?? null;
  }

  update(change: Partial<ViewPlace>) {
    const { place } = this;
    if (!place || (Object.keys(change) as (keyof ViewPlace)[]).every((key) => place[key] === change[key])) return;
    this.place = { ...place, ...change };
    this.host.place({ kind: "tab", tab: this.place });
  }
}

export interface PageOptions extends PageHandlers, PageSource {
  /** The page's size in CSS pixels while no view shows it. */
  size: { width: number; height: number };
  /** What `screen` reports while no view shows the page. Defaults to the page's own size. */
  screen?: ScreenSize;
  /** Device pixels per CSS pixel, fixed for the page's life. Defaults to the current display's. */
  scale?: number;
  /** A #rrggbb colour. It decides whether the page is told to use dark or light colours. */
  background?: string;
  zoomFactor?: number;
}

export interface PageHandle {
  readonly webContents: Electron.WebContents;
  readonly state: WebViewState;
  loadURL(url: string): void;
  focus(): void;
  blur(): void;
  back(): void;
  forward(): void;
  reload(): void;
  zoom(direction: ZoomDirection): number;
  setAudioMuted(muted: boolean): void;
  cdp(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  requestClose(): Promise<boolean>;
}

export function createPageHost(
  layout: SurfaceLayout,
  source: PageSource & PageHandlers & { background: string; zoomFactor: number },
  placement: Placement | null,
  hooks: Options = { theme: null },
): ViewHost {
  const passthrough = source.browserWindowOptions ?? {};
  const extensions = source.extensions ? controllerOf(source.extensions) : null;
  const partition = source.partition ?? extensions?.options.partition;
  return createHost(layout, {
    url: source.src,
    background: source.background,
    clipboardRead: !!source.clipboardRead,
    proxy: source.proxy ?? null,
    placement,
    browserWindowOptions: {
      ...passthrough,
      webPreferences: {
        ...passthrough.webPreferences,
        zoomFactor: source.zoomFactor * (passthrough.webPreferences?.zoomFactor ?? 1),
        ...(partition
          ? { partition: source.persist === false ? memoryPartition(partition) : persistentPartition(partition) }
          : {}),
        ...(source.preload ? { preload: path.resolve(source.preload) } : {}),
      },
    },
    forceZoom: source.forceZoom ?? null,
    pageZoom: source.zoomFactor,
  }, {
    ...hooks,
    openWindow: source.onOpenWindow,
    ...(extensions ? { extensions } : {}),
  });
}

export function connectHandlers(
  host: ViewHost,
  handlers: () => PageHandlers,
  onState?: (state: WebViewState) => void,
) {
  host.onState = (state) => {
    onState?.(state);
    handlers().onChange?.(state);
  };
  host.onOpenWindow = (details) => decideOpenWindow(handlers().onOpenWindow, details);
  host.onDownload = (progress) => handlers().onDownload?.(progress);
  host.onPermission = {
    request: (request) => handlers().onPermissionRequest?.(request) ?? Promise.resolve(false),
    check: (check) => handlers().onPermissionCheck?.(check) ?? false,
  };
  host.onMessage = (channel, data) => handlers().onMessage?.(channel, data);
  host.onDialog = (request) => handlers().onDialog?.(request) ?? Promise.resolve(unansweredDialog(request));
  host.onClosed = () => handlers().onClose?.();
}

export class Page implements PageHandle {
  readonly host: ViewHost;
  readonly scale: number;

  readonly placed: PlacedTab;

  constructor(
    private readonly options: PageOptions,
    surface: string | null = null,
  ) {
    this.scale = options.scale ?? installedBinding()?.displayScale?.() ?? 1;
    const tab = surface === null ? tabPlace(options) : null;
    const placement: Placement | null = tab ? { kind: "tab", tab } : surface === null ? null : { kind: "surface", key: surface };
    this.host = createPageHost(this.layout(), {
      ...options,
      background: options.background ?? "#ffffff",
      zoomFactor: options.zoomFactor ?? 1,
    }, placement);
    this.placed = new PlacedTab(this.host, tab);
    this.leaveView();
  }

  private layout(): SurfaceLayout {
    const { width, height } = this.options.size;
    return { x: 0, y: 0, ...deviceSize(width, height, this.scale), scale: this.scale };
  }

  leaveView() {
    if (this.host.closed) return;
    this.host.onEngine = null;
    this.host.onCursorChange = null;
    this.host.onPopupChange = null;
    this.host.onDevtoolsChange = null;
    this.host.onDevtoolsAction = null;
    this.host.onContextMenu = null;
    this.host.onQuit = null;
    this.host.onFrameSubmitted = null;
    connectHandlers(this.host, () => this.options);
    this.host.hide(this.options.screen ?? null);
    this.host.resize(this.layout());
    if (this.options.background) void this.host.setBackground(this.options.background);
  }

  setTab(tab: ViewTab) {
    this.placed.update(tab);
  }

  get webContents() {
    if (!browserHost || !(this.host instanceof browserHost.PageHost)) throw new Error("WebContents is only accessible in the browser host");
    return this.host.webContents;
  }

  get state() {
    return this.host.currentState;
  }

  loadURL(url: string) {
    this.host.navigate(url);
  }

  focus() {
    void this.host.focusContent();
  }

  blur() {
    this.host.blurContent();
  }

  back() {
    this.host.back();
  }

  forward() {
    this.host.forward();
  }

  reload() {
    this.host.reload();
  }

  zoom(direction: ZoomDirection) {
    return this.host.zoom(direction);
  }

  setAudioMuted(muted: boolean) {
    this.host.setAudioMuted(muted);
  }

  cdp(method: string, params?: Record<string, unknown>) {
    return this.host.cdp(method, params);
  }

  requestClose() {
    return this.host.requestClose();
  }

  close() {
    this.host.onClosed = null;
    this.host.stop();
  }
}

/** Makes a page that runs without being drawn. Give it to a <WebView> to show it. */
export function createPage(options: PageOptions): Page {
  return new Page(options);
}

/** Zooms pages by a ratio, once per site, because Chromium shares a site's zoom between its pages. */
export function zoomPages(pages: Iterable<Page>, ratio: number) {
  zoomPagesByHost([...pages].map((page) => page.host), ratio);
}
