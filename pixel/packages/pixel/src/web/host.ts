import type { SurfaceSink } from "../react/surface";
import { BrowserWindow, screen } from "electron";
import type { Session } from "electron";
import type { EngineKeyEvent, PasteEvent, PointerEvent, PointerShape, WheelEvent } from "../react";
import {
  allowClipboardRead,
  onDownloadFor,
  onPermissionFor,
  routeThroughProxy,
} from "./browser-session";
import type { DownloadProgress, PermissionCheck, PermissionGate, PermissionRequest, ProxySetting } from "./browser-session";
import { cursorShapeFor } from "./cursor";
import type { AttachedView, Placement } from "../extensions/link";
import { PageDialogs } from "./dialogs";
import type { DialogHandler } from "./dialogs";
import { DevtoolsWindow } from "./devtools";
import { FaviconCache } from "./favicon";
import { untilFirstDocument, untilRendered } from "./first-render";
import type { DevtoolsAction } from "./devtools";
import { frameRate, onFrameRateChange } from "./frame-rate";
import { PageInput } from "./input";
import { laidOutScript } from "./laid-out";
import { offscreenPreferences } from "./offscreen";
import { BitmapPresenter, presentPaint } from "./paint";
import { PopupWindow } from "./popup";
import { prepareSession } from "./session";
import { colorSchemeFor, cssSize, frameSizeFor, initialWebViewState, renderScaleFor } from "./types";
import type { DevtoolsDock, ScreenSize, SurfaceLayout, WebViewState } from "./types";
import { clampZoom, memorySiteZoom, nextZoom, zoomSite } from "./zoom";
import type { SiteZoom, ZoomDirection } from "./zoom";

import { QUIT_URL, decideOpenWindow, type OpenWindowPolicy } from "./policy";
export type { OpenWindowDecision, OpenWindowPolicy } from "./policy";

type UnloadAction =
  | { kind: "navigate"; url: string }
  | { kind: "back" }
  | { kind: "forward" }
  | { kind: "reload" }
  | { kind: "close" };

type ReservedWindowOptions = "width" | "height" | "useContentSize" | "show" | "paintWhenInitiallyHidden" | "webPreferences";
type ReservedWebPreferences = "offscreen" | "disableDialogs" | "backgroundThrottling";
export type BrowserWindowOptions = Omit<Electron.BrowserWindowConstructorOptions, ReservedWindowOptions> & {
  webPreferences?: Omit<Electron.WebPreferences, ReservedWebPreferences>;
};

function windowOptions(
  passthrough: BrowserWindowOptions,
  size: { width: number; height: number },
  offscreen: Electron.WebPreferences["offscreen"],
): Electron.BrowserWindowConstructorOptions {
  const { webPreferences, ...window } = passthrough;
  return {
    frame: false,
    skipTaskbar: true,
    fullscreenable: false,
    resizable: false,
    acceptFirstMouse: true,
    ...window,
    width: size.width,
    height: size.height,
    useContentSize: true,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      // with sandbox true this is safe, we enable so a users preload script runs inside iframes/webviews
      nodeIntegrationInSubFrames: true,
      contextIsolation: true,
      ...webPreferences,
      offscreen,
      disableDialogs: true,
      backgroundThrottling: false,
    },
  };
}

const FRAME_WAIT_MS = 1000;

export interface PageSurfaces {
  page: SurfaceSink;
  popup: SurfaceSink;
}

export interface HostOptions {
  url: string;
  background: string;
  clipboardRead: boolean;
  proxy: ProxySetting | null;
  browserWindowOptions: BrowserWindowOptions;
  placement?: Placement | null;
  siteZoom?: SiteZoom;
  pageZoom: number;
}

interface ExtensionEngine {
  attach(host: PageHost, placement: Placement): AttachedView;
}

const extensionEngines = new WeakMap<Session, ExtensionEngine>();

export function provideExtensionEngine(session: Session, engine: ExtensionEngine) {
  extensionEngines.set(session, engine);
}

export class PageHost {
  private surfaces: PageSurfaces | null = null;
  private readonly window: BrowserWindow;
  private readonly browserWindowOptions: BrowserWindowOptions;
  private readonly siteZoom: SiteZoom;
  private pageZoom: number;
  onState: ((state: WebViewState) => void) | null = null;
  private renderScale: number;
  private layout: SurfaceLayout;
  private state: WebViewState;
  private stopped = false;
  private stopWatchingFrameRate?: () => void;
  private contentFocused = false;
  private readonly input: PageInput;
  private readonly clipboardRead: boolean;
  private background: string;
  private pendingPopupSize: { width: number; height: number } | null = null;
  private readonly favicons = new FaviconCache();
  private faviconSeq = 0;
  private findText = "";
  private cdpAttached = false;
  private cdpReady: Promise<void> | null = null;
  private cdpEventHandlers = new Map<string, (params: unknown) => void>();
  private readonly onDisplayChange = () => {
    if (this.stopped) return;
    this.applyFrameRate();
  };
  private visible = true;
  private terminalVisible = true;
  private framePinned = false;
  private asleep = false;
  private focusEmulated = false;
  private throttled = true;
  private frameWait: ReturnType<typeof setTimeout> | null = null;
  private layoutAsked: ReturnType<typeof setTimeout> | null = null;
  private wholeSurfaceNext = true;
  private bitmaps: BitmapPresenter | null = null;
  private screenSize: ScreenSize | null = null;
  private lastFrameSize: { width: number; height: number } | null = null;
  onFrameSubmitted: (() => void) | null = null;
  cursorShape: PointerShape = "default";
  onCursorChange: ((shape: string) => void) | null = null;
  onOpenWindow: OpenWindowPolicy | null = null;
  onQuit: (() => void) | null = null;
  onDownload: ((progress: DownloadProgress) => void) | null = null;
  onPermission: PermissionGate | null = null;
  onDialog: DialogHandler | null = null;
  onMessage: ((channel: string, data: unknown) => void) | null = null;
  private readonly dialogs = new PageDialogs(() => this.onDialog);
  private unloadAction: UnloadAction | null = null;
  private leaving = false;
  private closeRequest: Promise<boolean> | null = null;
  private resolveClose: ((closed: boolean) => void) | null = null;
  private readonly popups: PopupWindow[] = [];
  private readonly extensionView: AttachedView | null;
  private firstLoad: { url: string } | null = null;
  onPopupChange: (() => void) | null = null;
  get popup(): PopupWindow | null {
    return this.popups[this.popups.length - 1] ?? null;
  }
  devtools: DevtoolsWindow | null = null;
  devtoolsFocused = false;
  onDevtoolsChange: (() => void) | null = null;
  onDevtoolsAction: ((action: DevtoolsAction) => void) | null = null;
  onContextMenu: ((params: Electron.ContextMenuParams) => void) | null = null;
  onClosed: (() => void) | null = null;

  constructor(layout: SurfaceLayout, options: HostOptions) {
    this.clipboardRead = options.clipboardRead;
    this.browserWindowOptions = options.browserWindowOptions;
    this.background = options.background;
    this.layout = layout;
    this.renderScale = renderScaleFor(layout);
    this.siteZoom = options.siteZoom ?? memorySiteZoom();
    this.pageZoom = options.pageZoom;
    this.state = { ...initialWebViewState(options.url), zoom: this.siteZoom.zoomFor(zoomSite(options.url)) };
    const size = this.contentSize(layout);
    this.window = new BrowserWindow(
      windowOptions(this.browserWindowOptions, size, offscreenPreferences(this.renderScale)),
    );
    // Chromium's default mode shares zoom between pages on one site and saves it to disk.
    this.window.webContents.setZoomMode("isolated");
    prepareSession(this.window.webContents.session);
    const proxied = options.proxy ? routeThroughProxy(this.window.webContents.session, options.proxy) : null;
    if (options.proxy) this.window.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    if (this.clipboardRead) allowClipboardRead(this.window.webContents);
    onDownloadFor(this.window.webContents, (progress) => this.onDownload?.(progress));
    this.gatePermissions(this.window.webContents);
    this.dialogs.watch(this.window.webContents);
    this.window.webContents.on("will-prevent-unload", this.onUnloadBlocked);
    this.input = new PageInput({
      contents: () => this.window.webContents,
      scale: () => this.layout.scale,
      focus: () => this.focusContent(),
      cdp: async (method, params) => {
        await this.attachCdp();
        return this.cdp(method, params);
      },
    });
    this.input.holdUntil(untilFirstDocument(this.window.webContents));
    this.window.webContents.setFrameRate(frameRate());
    this.window.on("closed", this.onWindowClosed);
    this.window.webContents.on("will-navigate", (event, url) => {
      if (this.quitLink(url)) event.preventDefault();
    });
    this.stopWatchingFrameRate = onFrameRateChange(this.onDisplayChange);
    screen.on("display-added", this.onDisplayChange);
    screen.on("display-removed", this.onDisplayChange);
    screen.on("display-metrics-changed", this.onDisplayChange);
    this.window.webContents.on("paint", (event, dirtyRect, image) => {
      const shmFrame = event.softwareFrame;
      if (!this.surfaces || !this.bitmaps) {
        event.texture?.release();
        shmFrame?.release();
        return;
      }
      const size = event.texture
        ? {
            width: event.texture.textureInfo.codedSize.width,
            height: event.texture.textureInfo.codedSize.height,
          }
        : shmFrame
          ? {
              width: shmFrame.frameInfo.contentRect.width,
              height: shmFrame.frameInfo.contentRect.height,
            }
          : image.getSize();
      const presented =
        event.texture || shmFrame
          ? presentPaint(
              this.surfaces.page,
              event.texture,
              shmFrame,
              image,
              dirtyRect,
              this.wholeSurfaceNext,
            )
          : this.bitmaps.push(image, dirtyRect, this.wholeSurfaceNext);
      if (!presented) return;
      this.wholeSurfaceNext = false;
      this.lastFrameSize = size;
      if (this.frameWait && this.fillsPage(size)) this.endFrameWaitOnceLaidOut();
      this.onFrameSubmitted?.();
    });
    this.window.webContents.on(
      "did-start-navigation",
      (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) this.updateState({ loading: true });
      },
    );
    this.window.webContents.on("did-stop-loading", () => this.updateNavigation(false));
    this.window.webContents.on("did-navigate", (_event, url) => {
      this.unloadSettled();
      this.input.holdUntil(untilRendered(this.window.webContents));
      if (urlHost(url) !== urlHost(this.state.url)) this.updateState({ favicon: null });
      this.applyZoom(url);
      this.updateNavigation(this.state.loading, url);
    });
    this.window.webContents.on("did-navigate-in-page", (_event, url, mainFrame) => {
      if (!mainFrame) return;
      this.unloadSettled();
      this.updateNavigation(this.state.loading, url);
    });
    this.window.webContents.on("did-fail-load", (_event, _code, _description, _url, mainFrame) => {
      if (mainFrame) this.unloadSettled();
    });
    this.window.webContents.on("page-favicon-updated", (_event, favicons) => {
      void this.loadFavicon(favicons);
    });
    this.window.webContents.on("page-title-updated", (_event, title) => {
      this.updateState({ title });
    });
    this.window.webContents.on("audio-state-changed", (event) => {
      this.updateState({ audible: event.audible });
    });
    this.window.webContents.on("media-capture-changed", (_event, capturing) => {
      this.updateState({ capturing });
    });
    this.window.webContents.on("cursor-changed", (_event, type) => {
      const shape = cursorShapeFor(type);
      if (shape === this.cursorShape) return;
      this.cursorShape = shape;
      this.onCursorChange?.(shape);
    });
    this.window.webContents.on("context-menu", (_event, params) => {
      this.onContextMenu?.(params);
    });
    this.window.webContents.on("ipc-message", (_event, channel, data) => {
      if (!channel.startsWith("pixel:")) this.onMessage?.(channel, data);
    });
    this.window.webContents.on("found-in-page", (_event, result) => {
      this.updateState({
        findMatches: { active: result.activeMatchOrdinal, total: result.matches },
      });
    });
    this.window.webContents.setWindowOpenHandler((details) =>
      this.handleWindowOpen(details, this.window.webContents),
    );
    this.window.webContents.on("did-create-window", (child) => this.adoptPopup(child));
    this.window.webContents.on("devtools-closed", () => {
      void this.emulateColorScheme().catch(() => {});
    });
    this.extensionView = this.attachExtensions(options);
    const before = [proxied, this.extensionView?.ready].filter((wait) => wait != null);
    if (before.length === 0) {
      void this.window.loadURL(options.url);
      return;
    }
    this.firstLoad = { url: options.url };
    void Promise.allSettled(before).then(() => {
      const first = this.firstLoad;
      this.firstLoad = null;
      if (first && !this.window.isDestroyed()) void this.window.loadURL(this.rewrite(first.url)).catch(() => {});
    });
  }

  private attachExtensions({ placement }: HostOptions): AttachedView | null {
    if (!placement) return null;
    const engine = extensionEngines.get(this.window.webContents.session);
    if (!engine) throw new Error("extensions has to come from createExtensions() with the page's partition.");
    return engine.attach(this, placement);
  }

  private rewrite(url: string): string {
    return this.extensionView?.rewrite(url) ?? url;
  }

  place(placement: Placement) {
    this.extensionView?.place(placement);
  }

  cssSize(): { width: number; height: number } {
    return cssSize(this.layout.width, this.layout.height, this.layout.scale);
  }

  get closed(): boolean {
    return this.stopped;
  }

  get currentState(): WebViewState {
    return this.state;
  }

  show(surfaces: PageSurfaces) {
    if (this.stopped) return;
    this.surfaces = surfaces;
    this.bitmaps = new BitmapPresenter(surfaces.page);
    this.wholeSurfaceNext = true;
    this.lastFrameSize = null;
    for (const popup of this.popups) popup.setSurface(surfaces.popup);
    void this.emulateScreen(null);
    this.window.webContents.startPainting();
    this.awaitFrame();
    this.window.webContents.invalidate();
  }

  /** The page keeps running without a view: it stops painting, but stays visible and focused. */
  hide(screenSize: ScreenSize | null) {
    if (this.stopped) return;
    this.devtools?.close();
    for (const popup of this.popups) popup.setSurface(null);
    this.surfaces?.page.close();
    this.surfaces = null;
    this.bitmaps = null;
    this.window.webContents.stopPainting();
    this.framePinned = false;
    this.setTerminalVisible(true);
    this.setVisible(true);
    this.applyFrameRate();
    void this.focusContent();
    void this.emulateScreen(screenSize);
  }

  private async emulateScreen(size: ScreenSize | null) {
    if (this.screenSize === size) return;
    this.screenSize = size;
    await this.attachCdp().catch(() => {});
    if (this.stopped || this.screenSize !== size) return;
    const applied = size
      ? this.cdp("Emulation.setDeviceMetricsOverride", {
          width: 0,
          height: 0,
          deviceScaleFactor: 0,
          mobile: false,
          screenWidth: size.width,
          screenHeight: size.height,
        })
      : this.cdp("Emulation.clearDeviceMetricsOverride");
    await applied.catch(() => {});
  }

  get webContents(): Electron.WebContents {
    return this.window.webContents;
  }

  executeJavaScript(source: string) {
    return this.webContents.executeJavaScript(source);
  }

  restartPainting() {
    this.webContents.stopPainting();
    this.webContents.startPainting();
  }

  setAudioMuted(muted: boolean) {
    if (this.stopped) return;
    this.window.webContents.setAudioMuted(muted);
    this.updateState({ muted });
  }

  resize(layout: SurfaceLayout, options?: { keepFrame?: boolean }) {
    if (this.stopped) return;
    if (
      this.layout.x === layout.x &&
      this.layout.y === layout.y &&
      this.layout.width === layout.width &&
      this.layout.height === layout.height &&
      this.layout.scale === layout.scale
    ) {
      return;
    }
    const sizeChanged =
      this.layout.width !== layout.width ||
      this.layout.height !== layout.height ||
      this.layout.scale !== layout.scale;
    this.layout = layout;
    this.renderScale = renderScaleFor(layout);
    if (!sizeChanged) return;
    if (!options?.keepFrame) this.surfaces?.page.clear();
    const size = this.contentSize(layout);
    this.awaitFrame();
    this.window.setContentSize(size.width, size.height, false);
    this.extensionView?.resized();
  }

  navigate(url: string) {
    if (this.firstLoad) {
      this.firstLoad = { url };
      return;
    }
    this.unload({ kind: "navigate", url });
  }

  back() {
    if (this.window.webContents.navigationHistory.canGoBack()) this.unload({ kind: "back" });
  }

  forward() {
    if (this.window.webContents.navigationHistory.canGoForward()) this.unload({ kind: "forward" });
  }

  reload() {
    if (this.state.loading) this.window.webContents.stop();
    else this.unload({ kind: "reload" });
  }

  requestClose(): Promise<boolean> {
    if (this.stopped) return Promise.resolve(true);
    this.closeRequest ??= new Promise<boolean>((resolve) => {
      this.resolveClose = resolve;
      this.unload({ kind: "close" });
    });
    return this.closeRequest;
  }

  private unload(action: UnloadAction) {
    this.dialogs.dismiss();
    this.unloadAction = action;
    this.perform(action);
  }

  private perform(action: UnloadAction) {
    const contents = this.window.webContents;
    switch (action.kind) {
      case "navigate":
        contents.loadURL(this.rewrite(action.url)).catch(() => {});
        return;
      case "back":
        contents.navigationHistory.goBack();
        return;
      case "forward":
        contents.navigationHistory.goForward();
        return;
      case "reload":
        contents.reload();
        return;
      case "close":
        this.window.close();
        return;
    }
  }

  private readonly onUnloadBlocked = (event: Electron.Event) => {
    const action = this.unloadAction;
    this.unloadAction = null;
    if (this.leaving || !action || !this.onDialog) {
      this.leaving = false;
      event.preventDefault();
      return;
    }
    const contents = this.window.webContents;
    void this.dialogs
      .ask(contents, {
        type: "beforeunload",
        message: "",
        defaultText: "",
        origin: urlOrigin(contents.getURL()),
        reload: action.kind === "reload",
      })
      .then((answer) => {
        if (action.kind === "close") return this.settleClose(answer.accepted);
        if (!answer.accepted || this.stopped) return;
        this.leaving = true;
        this.perform(action);
      });
  };

  private unloadSettled() {
    this.unloadAction = null;
    this.leaving = false;
  }

  private settleClose(closed: boolean) {
    if (closed) return this.stop();
    this.resolveClose?.(false);
    this.resolveClose = null;
    this.closeRequest = null;
  }

  // Sets the factor on each navigation, so a factor Chromium saved for the site never stays
  private applyZoom(url: string) {
    const factor = this.siteZoom.zoomFor(zoomSite(url));
    this.window.webContents.setZoomFactor(clampZoom(factor * this.pageZoom));
    if (factor !== this.state.zoom) this.updateState({ zoom: factor });
  }

  // Applies the site zoom and page zoom again, after either changed
  refreshZoom(): void {
    if (this.stopped) return;
    this.applyZoom(this.window.webContents.getURL() || this.state.url);
    for (const popup of this.popups) popup.applyZoom();
  }

  scaleZoom(ratio: number): void {
    this.pageZoom *= ratio;
    this.refreshZoom();
  }

  get defaultZoom(): number {
    return this.siteZoom.defaultZoom();
  }

  setZoom(factor: number | null): void {
    this.siteZoom.setZoom(this.zoomedSite(), factor === null ? null : clampZoom(factor));
    this.refreshZoom();
  }

  zoom(direction: ZoomDirection): number {
    this.setZoom(direction === 0 ? null : nextZoom(this.siteZoom.zoomFor(this.zoomedSite()), direction));
    return this.state.zoom;
  }

  private zoomedSite(): string {
    return zoomSite(this.window.webContents.getURL() || this.state.url);
  }

  attachCdp(): Promise<void> {
    this.cdpReady ??= this.attachDebugger().catch((error: unknown) => {
      this.cdpReady = null;
      throw error;
    });
    return this.cdpReady;
  }

  private async attachDebugger(): Promise<void> {
    if (!this.cdpAttached) this.listenToDebugger();
    await this.cdp("Runtime.enable");
    await this.cdp("Page.enable");
    await this.emulateColorScheme();
  }

  private listenToDebugger() {
    this.window.webContents.debugger.attach("1.3");
    this.cdpAttached = true;
    this.window.webContents.debugger.on("message", (_event, method, params) => {
      this.cdpEventHandlers.get(method)?.(params);
    });
  }

  async setBackground(background: string): Promise<void> {
    this.background = background;
    this.devtools?.setColorScheme(colorSchemeFor(background));
    await this.emulateColorScheme();
  }

  private async emulateColorScheme(): Promise<void> {
    if (!this.cdpAttached) return;
    await this.cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: colorSchemeFor(this.background) }],
    });
  }

  cdp(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.window.webContents.debugger.sendCommand(method, params) as Promise<
      Record<string, unknown>
    >;
  }

  onCdpEvent(method: string, handler: ((params: unknown) => void) | null) {
    if (handler) this.cdpEventHandlers.set(method, handler);
    else this.cdpEventHandlers.delete(method);
  }

  private get seen(): boolean {
    return this.visible && this.terminalVisible;
  }

  private get kept(): boolean {
    return this.seen || this.framePinned || !this.throttled;
  }

  private applyFrameRate() {
    const wanted = this.seen || this.framePinned || this.frameWait;
    const awake = this.kept || this.state.loading;
    // A sleeping page draws nothing, and after a slow rate its first change once shown is drawn a second late or never
    this.window.webContents.setFrameRate(wanted || !awake ? frameRate() : 4);
    void this.applyFocusEmulation();
    this.applySleep();
  }

  private async applyFocusEmulation() {
    const enabled = this.contentFocused && this.kept;
    if (this.focusEmulated === enabled) return;
    this.focusEmulated = enabled;
    await this.setFocusEmulation(enabled).catch(() => {});
  }

  private applySleep() {
    const asleep = !this.kept && !this.frameWait && !this.state.loading;
    if (this.asleep === asleep) return;
    this.asleep = asleep;
    const contents = this.window.webContents;
    if (asleep) {
      contents.setBackgroundThrottling(true);
      contents.setHidden(true);
    } else {
      contents.setHidden(false);
      contents.setBackgroundThrottling(false);
    }
  }

  private awaitFrame() {
    if (this.frameWait) clearTimeout(this.frameWait);
    this.frameWait = setTimeout(() => this.endFrameWait(), FRAME_WAIT_MS);
    this.applyFrameRate();
  }

  private endFrameWaitOnceLaidOut() {
    const wait = this.frameWait;
    if (this.layoutAsked === wait) return;
    this.layoutAsked = wait;
    const size = frameSizeFor(this.layout, this.renderScale);
    void this.executeJavaScript(laidOutScript(size.width, size.height)).catch(() => {}).then(() => {
      if (this.frameWait === wait) this.endFrameWait();
    });
  }

  private endFrameWait() {
    if (this.frameWait) clearTimeout(this.frameWait);
    this.frameWait = null;
    if (!this.stopped) this.applyFrameRate();
  }

  private fillsPage(frame: { width: number; height: number }): boolean {
    const page = this.contentSize(this.layout);
    return (
      Math.abs(frame.width - page.width * this.renderScale) <= 2 &&
      Math.abs(frame.height - page.height * this.renderScale) <= 2
    );
  }

  setBackgroundThrottling(allowed: boolean) {
    if (this.stopped || this.throttled === allowed) return;
    this.throttled = allowed;
    this.applyFrameRate();
  }

  setTerminalVisible(visible: boolean) {
    if (this.stopped || this.terminalVisible === visible) return;
    this.terminalVisible = visible;
    this.applyFrameRate();
    if (visible) this.window.webContents.invalidate();
    for (const popup of this.popups) popup.setTerminalVisible(visible);
    this.devtools?.setTerminalVisible(visible);
  }

  pinFrameRate(pinned: boolean) {
    if (this.framePinned === pinned || this.stopped) return;
    this.framePinned = pinned;
    this.applyFrameRate();
  }

  frameSize(): { width: number; height: number } | null {
    return this.lastFrameSize;
  }

  find(text: string) {
    this.findText = text;
    if (!text) {
      this.stopFind();
      return;
    }
    this.window.webContents.findInPage(text);
  }

  findNext(forward: boolean) {
    if (!this.findText) return;
    this.window.webContents.findInPage(this.findText, { forward, findNext: true });
  }

  stopFind() {
    this.findText = "";
    this.window.webContents.stopFindInPage("clearSelection");
    this.updateState({ findMatches: null });
  }

  focusContent(): Promise<void> | undefined {
    if (this.stopped) return;
    this.blurDevtools();
    if (this.contentFocused) return;
    this.window.focus();
    this.window.webContents.focus();
    this.contentFocused = true;
    return this.applyFocusEmulation();
  }

  openDevtools(surface: SurfaceSink, layout: SurfaceLayout, dock: DevtoolsDock) {
    if (this.devtools || this.stopped) return;
    const devtools = new DevtoolsWindow(
      this.window.webContents,
      surface,
      layout,
      dock,
      this.background,
      this.renderScale,
      (action) => this.onDevtoolsAction?.(action),
      () => {
        if (this.devtools !== devtools) return;
        this.devtools = null;
        this.devtoolsFocused = false;
        this.onDevtoolsChange?.();
      },
    );
    devtools.onCursorChange = () => this.onCursorChange?.(devtools.cursorShape);
    devtools.setTerminalVisible(this.terminalVisible);
    devtools.setVisible(this.visible);
    this.devtools = devtools;
    this.onDevtoolsChange?.();
  }

  closeDevtools() {
    this.devtools?.close();
  }

  focusDevtools() {
    if (this.devtoolsFocused || !this.devtools) return;
    this.blurContent();
    this.devtoolsFocused = true;
    this.devtools.focus();
  }

  blurDevtools() {
    if (!this.devtoolsFocused) return;
    this.devtoolsFocused = false;
    this.devtools?.blur();
  }

  inspect(x: number, y: number) {
    this.window.webContents.inspectElement(Math.round(x), Math.round(y));
  }

  selectionText() {
    return this.input.selectionText();
  }

  blurContent() {
    if (!this.contentFocused || this.stopped) return;
    this.input.releaseKeys();
    this.window.blurWebView();
    this.contentFocused = false;
    void this.applyFocusEmulation();
  }

  private async setFocusEmulation(enabled: boolean) {
    await this.attachCdp();
    await this.cdp("Emulation.setFocusEmulationEnabled", { enabled });
  }

  pointer(event: PointerEvent) {
    if (this.stopped) return;
    this.input.pointer(event);
  }

  wheel(event: WheelEvent) {
    if (this.stopped) return;
    this.input.wheel(event);
  }

  key(event: EngineKeyEvent) {
    if (this.stopped) return;
    this.input.key(event);
  }

  sendToPage(channel: string, payload: unknown): void {
    try {
      this.window.webContents.send(channel, payload);
    } catch {}
  }

  hasContents(id: number): boolean {
    return this.window.webContents.id === id;
  }

  paste(text: string) {
    this.input.paste(text);
  }

  pasteEvent(event: PasteEvent) {
    this.input.pasteEvent(event);
  }

  setActive(active: boolean) {
    if (this.stopped) return;
    if (!active) {
      this.blurContent();
      this.input.releaseModifiers();
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.teardown();
    this.window.destroy();
  }

  private teardown() {
    if (this.frameWait) clearTimeout(this.frameWait);
    this.frameWait = null;
    this.dialogs.dismiss();
    this.resolveClose?.(true);
    this.resolveClose = null;
    for (const popup of [...this.popups]) popup.close();
    this.devtools?.close();
    this.stopWatchingFrameRate?.();
    this.stopWatchingFrameRate = undefined;
    screen.off("display-added", this.onDisplayChange);
    screen.off("display-removed", this.onDisplayChange);
    screen.off("display-metrics-changed", this.onDisplayChange);
    this.surfaces?.page.close();
  }

  private readonly onWindowClosed = () => {
    if (this.stopped) return;
    this.stopped = true;
    this.teardown();
    this.onClosed?.();
  };

  setVisible(visible: boolean) {
    if (this.stopped) return;
    if (this.visible === visible) return;
    this.visible = visible;
    this.popup?.setVisible(visible);
    this.devtools?.setVisible(visible);
    this.applyFrameRate();
    if (visible) this.window.webContents.invalidate();
  }

  private contentSize(layout: SurfaceLayout) {
    return cssSize(layout.width, layout.height, layout.scale);
  }

  invalidate(): void {
    if (this.stopped) return;
    this.wholeSurfaceNext = true;
    this.window.webContents.invalidate();
  }

  private async loadFavicon(urls: string[]) {
    const seq = ++this.faviconSeq;
    const file = await this.favicons.resolve(urls, this.window.webContents.session).catch(() => null);
    if (file && seq === this.faviconSeq && !this.stopped) this.updateState({ favicon: file });
  }

  private updateNavigation(loading: boolean, url?: string) {
    if (this.stopped) return;
    const contents = this.window.webContents;
    this.updateState({
      url: url ?? contents.getURL(),
      loading,
      canGoBack: contents.navigationHistory.canGoBack(),
      canGoForward: contents.navigationHistory.canGoForward(),
    });
  }

  private updateState(update: Partial<WebViewState>) {
    const previous = this.state;
    const wasLoading = this.state.loading;
    this.state = { ...this.state, ...update };
    if (this.state.loading !== wasLoading && !this.stopped) {
      if (wasLoading) {
        this.awaitFrame();
        this.window.webContents.invalidate();
      } else this.applyFrameRate();
    }
    this.onState?.(this.state);
    this.extensionView?.stateChanged(previous);
  }

  private quitLink(url: string): boolean {
    if (!url.startsWith(QUIT_URL)) return false;
    setImmediate(() => {
      if (!this.stopped) this.onQuit?.();
    });
    return true;
  }

  private handleWindowOpen(
    details: Electron.HandlerDetails,
    opener: Electron.WebContents,
  ): Electron.WindowOpenHandlerResponse {
    const { url, disposition, features } = details;
    if (this.quitLink(url)) return { action: "deny" };
    const decision = decideOpenWindow(this.onOpenWindow ?? undefined, details);
    if (decision === "deny") return { action: "deny" };
    if (decision === "navigate") {
      void opener.loadURL(url);
      return { action: "deny" };
    }
    const wantsTab = disposition === "foreground-tab" || disposition === "background-tab";
    const size = wantsTab ? this.tabPopupSize() : this.popupSize(features);
    this.pendingPopupSize = size;
    return {
      action: "allow",
      overrideBrowserWindowOptions: windowOptions(this.browserWindowOptions, size, {
        useSharedTexture: false,
        deviceScaleFactor: this.renderScale,
      }),
    };
  }

  private gatePermissions(contents: Electron.WebContents) {
    onPermissionFor(contents, {
      request: (request: PermissionRequest) =>
        this.onPermission ? this.onPermission.request(request) : Promise.resolve(false),
      check: (check: PermissionCheck) => this.onPermission?.check(check) ?? false,
    });
  }

  private adoptPopup(child: Electron.BrowserWindow) {
    if (this.clipboardRead) allowClipboardRead(child.webContents);
    this.gatePermissions(child.webContents);
    this.dialogs.watch(child.webContents);
    const size = this.pendingPopupSize ?? { width: 480, height: 360 };
    this.pendingPopupSize = null;
    child.webContents.on("did-create-window", (grandchild) => this.adoptPopup(grandchild));
    const popup = new PopupWindow(
      child,
      this.surfaces?.popup ?? null,
      size,
      this.renderScale,
      () => this.layout.scale,
      () => this.onPopupChange?.(),
      () => {
        const at = this.popups.indexOf(popup);
        if (at < 0) return;
        const wasTop = at === this.popups.length - 1;
        this.popups.splice(at, 1);
        if (wasTop && this.visible) this.popup?.setVisible(true);
        this.onPopupChange?.();
      },
      (details) => this.handleWindowOpen(details, child.webContents),
      (url) => clampZoom(this.siteZoom.zoomFor(zoomSite(url)) * this.pageZoom),
    );
    popup.setTerminalVisible(this.terminalVisible);
    popup.onCursorChange = () => {
      if (this.popup === popup) this.onCursorChange?.(popup.cursorShape);
    };
    this.popup?.setVisible(false);
    this.popups.push(popup);
    this.onPopupChange?.();
  }

  private tabPopupSize(): { width: number; height: number } {
    const content = this.contentSize(this.layout);
    return {
      width: Math.max(280, Math.round(content.width * 0.9)),
      height: Math.max(280, Math.round(content.height * 0.9)),
    };
  }

  private popupSize(features: string): { width: number; height: number } {
    const requested = (name: string) => {
      const match = features.match(new RegExp(`${name}=(\\d+)`));
      return match ? Number(match[1]) : 0;
    };
    const content = this.contentSize(this.layout);
    const clamp = (value: number, fallback: number, max: number) =>
      Math.max(280, Math.min(value || fallback, max));
    return {
      width: clamp(requested("width"), Math.round(content.width * 0.62), Math.round(content.width * 0.85)),
      height: clamp(requested("height"), Math.round(content.height * 0.68), Math.round(content.height * 0.8)),
    };
  }
}

function urlOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function urlHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
