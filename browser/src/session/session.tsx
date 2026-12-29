import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { app, clipboard, nativeTheme, screen, shell, systemPreferences } from "electron";
import { useLayoutEffect } from "react";
import { cancelable, createPage, createRoot, initialWebViewState, zoomPages, type KeyEvent } from "@zenbu-labs/pixel";
import type {
  DevtoolsDock,
  DialogAnswer,
  DialogRequest,
  DownloadProgress,
  EngineKeyEvent,
  Page,
  ResumeLauncher,
  Root,
  WebViewHandle,
  WebViewState,
} from "@zenbu-labs/pixel";
import { callerTty, detect } from "@zenbu-labs/pixel/terminal";
import type { Pane, Terminal } from "@zenbu-labs/pixel/terminal";
import type { SshTunnelRef } from "@zenbu-labs/pixel/ssh";

import {
  commandLabel,
  engineBySearch,
  ENGINE_LOG_FILE,
  fetchLatestRelease,
  imageRate,
  installedChannel,
  installedVersion,
  LAUNCH_ENV,
  listStep,
  maxFps,
  renderEnv,
  setSidePanelWidth,
  settings as settingsTable,
  SETTINGS_FILE,
  SHORTCUTS_FILE,
  sidePanelWidth,
  socketTerminal,
  store,
  SUGGESTIONS_OFF,
  terminalSocket,
  upgradeCommand,
} from "shared";
import type { CommandId, InstanceRow } from "shared";
import { bundledAsset } from "../assets";
import { CopyOnSelect, Grab, reactGrabPreloadPath } from "../grab/grab";
import type { GrabRegion } from "../grab/grab";
import { grabScreenshot } from "../grab/screenshot";
import { AgentPaneFinder } from "../grab/target";
import type { EmbeddedAgent } from "../grab/target";
import type { ZoomDirection } from "../zoom";


import type { RecordTarget } from "../record/recorder";
import { RecordSession } from "../record/session";
import type { RecordActions } from "../record/types";
import { Registry } from "../registry";
import { Chrome } from "../ui/chrome";
import { menuItems } from "../ui/context-menu";
import type {
  ChromeActions,
  ChromeLayout,
  DevtoolsView,
  DownloadView,
  PageMenuItem,
  PageMenuView,
  TabActions,
  TabView,
  ToastView,
  ReleaseView,
  ImportView,
  NewTabResult,
  NewTabView,
} from "../ui/types";
import { displayUrl, isLocalhost, normalizeUrl, searchOrUrl, searchUrlFor } from "../url";
import type { SearchUrl } from "../url";
import { internalHostOf } from "../pages/internal";
import { addressBarUrl } from "../pages/navigation";
import { HOME_URL, START_URL } from "../pages/scheme";
import type { PageContext } from "../pages/scheme";
import { makeTheme } from "../ui/theme";
import { browserIcon, findSources, ImportError, importProfile } from "../import";
import type { ImportFailure, ImportSource } from "../import";
import { BROWSING_DATA_KINDS, browsingSession, clearBrowsingData } from "./browsing-data";
import type { BrowsingDataKind } from "./browsing-data";
import { TabDialogs } from "./dialogs";
import { canCopyImage, copyImage } from "./copy-image";
import { pageMenuGroups } from "./page-menu";
import { PermissionPrompts } from "./permissions";
import type { MediaDevice } from "./permissions";
import { clampDevtoolsFraction, computeLayout, dividerFraction, recordBarHeight } from "./layout";

const DEV_BUILD = !process.env.TERMINAL_BROWSER_DIST_ROOT;
import type { SessionLayout, SurfaceLayout } from "./layout";
import { SettingsManager } from "./settings";
import { Telemetry } from "../telemetry";
import { fetchSuggestions } from "./suggest";
import { historyMatch, recentKey, recentUrlsAt } from "./recent-urls";
import type { RecentEntry, RecentMatch, RecentUrls } from "./recent-urls";
import { TabManager, tabHandle } from "./tabs";
import { holdTunnel } from "./tunnels";
import { EXTENSIONS_PAGE, SessionExtensions } from "./extensions";
import { AddressKeyword } from "./address-keyword";
import { launchPane } from "./pane-launch";
import { extensionWindowOpenUrl } from "../extensions/window-open";
import type { ExtensionActions } from "../ui/extension-types";
import { loadSession, newResumeId, removeSession, saveSession } from "./resume";
import type { SavedSession } from "./resume";

function TerminalTitle({ text, show }: { text: string; show: (text: string) => void }) {
  useLayoutEffect(() => show(text), [text]);
  return null;
}

function splitChord(label: string): [string, string] {
  const at = label.lastIndexOf("+", label.length - 2);
  return at < 0 ? ["", label] : [label.slice(0, at), label.slice(at + 1)];
}

function zoomShortcut(out: string, into: string): string {
  if (!out || !into) return out || into;
  const [outMods, outKey] = splitChord(out);
  const [inMods, inKey] = splitChord(into);
  if (outMods !== inMods) return `${out} / ${into}`;
  const plus = inKey === "=" ? "+" : inKey;
  return outMods ? `${outMods} ${outKey}/${plus}` : `${outKey}/${plus}`;
}

function displayHz(): number {
  try {
    return Math.max(0, screen.getPrimaryDisplay().displayFrequency);
  } catch {
    return 0;
  }
}
import type { Tab } from "./tabs";

export interface ViewContext {
  tty?: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  launcher: ResumeLauncher | null;
  resumeToken: string | undefined;
  onClose(code: number): void;
}

export interface SessionContext extends ViewContext {
  key: string;
  argv: string[];
  cdpPort: number | null;
  headless: HeadlessOptions | null;
}

export interface HeadlessOptions {
  viewport: { width: number; height: number };
  tunnel: SshTunnelRef | null;
}

const HEADLESS_SCREEN = { width: 1920, height: 1080 };
const DARK_BACKGROUND = "#1e2026";
const LIGHT_BACKGROUND = "#ffffff";

const parsedIdle = Number(process.env.TERMINAL_BROWSER_HEADLESS_IDLE_MS);
const HEADLESS_IDLE_MS = Number.isFinite(parsedIdle) && parsedIdle > 0 ? parsedIdle : 30 * 60_000;

export interface SessionHandle {
  ready: Promise<void>;
  close(code?: number, options?: { terminalClosed?: boolean }): void;
  nudgeResize(): void;
  appWillExit(): void;
  readonly headless: boolean;
  readonly attached: boolean;
  attach(view: ViewContext): void;
  detach(): void;
  pageContext(): PageContext;
  showsStartPage(): boolean;
}

export function createSession(ctx: SessionContext): SessionHandle {
  const session = new Session(ctx);
  const ready = session.start().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    session.shutdown(1);
  });
  return {
    ready,
    close: (code = 0, options = {}) => session.shutdown(code, options.terminalClosed ?? false),
    nudgeResize: () => session.nudgeResize(),
    appWillExit: () => session.appWillExit(),
    headless: ctx.headless !== null,
    get attached() {
      return session.attached;
    },
    attach: (view) => session.attach(view),
    detach: () => session.detach(),
    pageContext: () => session.pageContext(),
    showsStartPage: () => session.showsStartPage(),
  };
}


const FONT_FILE = path.join("fonts", "JetBrainsMono-Regular.ttf");

function bundledFontPath(): string {
  const found = bundledAsset(FONT_FILE);
  if (!found) throw new Error(`bundled font missing: ${FONT_FILE} (searched up from ${__dirname})`);
  return found;
}

interface NewTabState {
  query: string;
  earlyKeys: number;
  history: "exact" | "partial" | null;
  recent: RecentMatch[];
  suggestions: string[];
  index: number;
  seq: number;
  timer: ReturnType<typeof setTimeout> | null;
  openedWithoutTabs: boolean;
  browsing: { filter: string; index: number; direct: boolean } | null;
}

const IMPORT_SUPPORTED = process.platform === "darwin" || process.platform === "linux";
const FULL_DISK_ACCESS_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";

interface NewTabItem extends NewTabResult {
  open: { url: string } | { search: string } | "browse";
}

const TAB_HISTORY_COPY = { label: "Tab history", empty: "Nothing visited yet", none: "No matches" };
const NOTIFICATION_TOAST_MS = 6000;
const NEWEST_LIMIT = 100;
const BROWSE_LIMIT = 1000;

function visitedItem(entry: RecentEntry): NewTabItem {
  return {
    text: isLocalhost(entry.url) || !entry.title ? displayUrl(entry.url) : entry.title,
    favicon: entry.favicon,
    icon: /^https?:/.test(entry.url) ? null : "file",
    open: { url: entry.url },
  };
}

function withSavedFavicon(item: NewTabItem): NewTabItem {
  return { ...item, favicon: item.favicon && fs.existsSync(item.favicon) ? item.favicon : null };
}

interface ClearDataState {
  checked: Set<BrowsingDataKind>;
  clearing: boolean;
}

interface BrowserImportState {
  sources: ImportSource[];
  browser: string | null;
  profile: string | null;
  icons: Map<string, string>;
  importing: boolean;
  failure: ImportView["failure"];
}

let visitsWatched = false;

function watchVisits() {
  if (visitsWatched) return;
  visitsWatched = true;
  app.on("web-contents-created", (_event, contents) => {
    let last: string | null = null;
    const visited = (url: string) => {
      const store = recentUrlsAt(contents.session.storagePath);
      const key = recentKey(url);
      if (!store.enabled || !key || key === last) return;
      last = key;
      store.visit(key);
    };
    contents.on("did-navigate", (_navigated, url) => visited(url));
    contents.on("did-navigate-in-page", (_navigated, url, mainFrame) => {
      if (mainFrame) visited(url);
    });
  });
}

// fixme: placeholder copy
const EXTENSIONS_LABEL = "Extensions";
const DEFAULT_SIDE_PANEL_WIDTH = 360;

class Session {
  private readonly ctx: SessionContext;
  private view: ViewContext;
  private terminal: Terminal | null;
  private readonly pageScale: number;
  private releaseTunnel: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly marker: string;
  private ownPane: Pane | null = null;
  private finding: Promise<Pane | null> | null = null;
  private readonly argv: string[];
  private readonly sessionFlags: {
    clipboardRead: boolean;
    transparent: boolean;
  };
  private readonly partition: string | null;
  private readonly recentUrls: RecentUrls;
  private readonly socksPort: number | null;
  private readonly browserPreload: string;
  private readonly settings = new SettingsManager(
    {
      requestRender: () => this.render(),
      settingsChanged: () => {
        if (this.recentUrls) this.applyRecentSettings();
        this.applyRenderSettings();
        this.recalculateLayout();
        this.render();
      },
      toast: (text, state) => this.showToast(text, state),
      setClipboard: (text) => this.root?.setClipboard(text),
      overlayOpened: () => this.enterOverlay([]),
      overlayClosed: () => this.leaveOverlay(),
      release: () => this.release,
    },
    { settings: SETTINGS_FILE, shortcuts: SHORTCUTS_FILE },
  );
  private readonly release: ReleaseView = {
    version: installedVersion() ?? "dev",
    latest: null,
    upgrade: upgradeCommand(),
  };
  private readonly telemetry = new Telemetry({
    version: this.release.version,
    usageEnabled: () => this.settings.get("telemetry.usage") !== "off",
    crashReportsEnabled: () => false,
    terminal: () => this.terminal?.name ?? null,
  });
  private readonly tabs: TabManager;
  private readonly fallbackState: WebViewState;

  private root: Root | null = null;
  private registry: Registry | null = null;

  private layout: ChromeLayout | null = null;
  private surfaceLayout: SurfaceLayout | null = null;
  private tabRects: { plain: ChromeLayout["page"]; docked: ChromeLayout["page"] } | null = null;

  private shuttingDown = false;
  private appExiting = false;
  private resumeId = "";
  private resumeSave: ReturnType<typeof setTimeout> | null = null;
  private resumeSaved = "";
  private devtoolsDockSide: DevtoolsDock = "bottom";
  private devtoolsFraction = 0.4;
  private devtoolsPanel: string | null = null;
  private dividerHover = false;
  private dividerDragging = false;
  private dividerRenderAt = 0;
  private sidePanelCssWidth = DEFAULT_SIDE_PANEL_WIDTH;
  private toolbarShown = true;
  private pageMenu:
    | {
        kind: "page";
        x: number;
        y: number;
        params: Electron.ContextMenuParams;
        canCopyImage: boolean;
        extensionItems: PageMenuItem[];
      }
    | { kind: "toolbar" }
    | { kind: "tab"; tabId: number; x: number; y: number }
    | { kind: "action"; extensionId: string; items: PageMenuItem[]; x: number; y: number }
    | null = null;
  private extensions: SessionExtensions | null = null;
  private pageMenuKeys: { menu: object | null; path: number[] } = { menu: null, path: [] };
  private urlText = "";
  private readonly keyword = new AddressKeyword(
    () => this.extensions?.extensions ?? null,
    () => {
      this.refreshAddressCapture();
      this.render();
    },
  );
  private terminalFocused = true;
  private renamingTab: number | null = null;

  private clearData: ClearDataState | null = null;
  private browserImport: BrowserImportState | null = null;
  private findOpen = false;
  private urlEditOpen = false;
  private palette: { query: string; index: number } | null = null;
  private newTab: NewTabState | null = null;
  private zoomHud: number | null = null;
  private zoomHudTimer: ReturnType<typeof setTimeout> | null = null;
  private download: DownloadView | null = null;
  private downloadTimer: ReturnType<typeof setTimeout> | null = null;
  private toast: ToastView | null = null;
  private profiling = false;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly permissions = new PermissionPrompts({
    canAsk: () => this.root !== null,
    requestRender: () => this.render(),
    deviceAccess: (device) => this.deviceAccess(device),
  });
  private readonly dialogs = new TabDialogs({
    requestRender: () => this.render(),
    opened: (tabId) => {
      if (tabId !== this.tabs.active?.id) return;
      this.blurToOverlay();
      if (!this.overlayOpen()) this.setCaptureKeys(this.pageKeyCapture());
    },
    answered: (tabId) => {
      if (tabId !== this.tabs.active?.id || this.overlayOpen()) return;
      this.setCaptureKeys(this.pageKeyCapture());
      if (!this.findOpen) this.refocusPage();
    },
  });
  private readonly closing = new Set<number>();
  private readonly activeBeforeLeaveQuestion = new Map<number, number>();
  private records = new Map<number, RecordSession>();
  private grabs = new Map<number, Grab>();
  private copyWatchers = new Map<number, CopyOnSelect>();
  private readonly copyOnSelect: boolean;
  private agentPanes: AgentPaneFinder;
  private shownRecord: RecordSession | null = null;
  private recordStarting = false;
  private readonly defaultUrl: string;
  private captureKeys: string[] = [];

  constructor(ctx: SessionContext) {
    this.ctx = ctx;
    this.view = ctx;
    this.pageScale = displayScaleAtCursor();
    this.defaultUrl = ctx.env.TERMINAL_BROWSER_START_PAGE === "1" ? START_URL : HOME_URL;
    this.terminal = ctx.headless ? null : terminalOf(ctx.env);
    this.marker = `terminal-browser:${ctx.key}`;
    this.argv = ctx.argv;
    this.agentPanes = this.findAgentPanes();
    this.sessionFlags = {
      clipboardRead: this.argv.includes("--allow-clipboard-read"),
      transparent: this.argv.includes("--transparent"),
    };
    const sshTarget = flagValue(this.argv, "--ssh");
    const socksPort = Number(flagValue(this.argv, "--socks-port"));
    this.socksPort = Number.isInteger(socksPort) && socksPort > 0 ? socksPort : null;
    this.partition = sshTarget ? `ssh-${sshTarget.replace(/[^A-Za-z0-9@._-]/g, "-")}` : null;
    if (this.partition && ctx.headless?.tunnel) this.releaseTunnel = holdTunnel(this.partition, ctx.headless.tunnel);
    this.recentUrls = recentUrlsAt(browsingSession(this.partition).storagePath);
    this.applyRecentSettings();
    watchVisits();
    this.fallbackState = { ...initialWebViewState(""), loading: false };
    this.copyOnSelect = ctx.env.TERMINAL_BROWSER_COPY_ON_SELECT === "1";
    this.browserPreload = reactGrabPreloadPath(this.copyOnSelect);
    this.tabs = new TabManager(
      {
        createPage: (tab) => this.createHeadlessPage(tab),
        onActivated: () => {
          this.pageMenu = null;
          this.extensions?.tabActivated();
          this.placePages();
          if (this.tabs.active && this.dialogs.has(this.tabs.active.id)) this.blurToOverlay();
          if (!this.overlayOpen()) this.setCaptureKeys(this.pageKeyCapture());
          this.reconcileRecord();
          this.recalculateLayout();
          this.render();
          this.registry?.update();
        },
        onPageMenu: (params) => void this.openPageMenu(params),
        onTabOpened: (opener, url) => this.records.get(opener.id)?.linkOpened(url),
        tabSwitchAllowed: () => !this.activeRecord()?.reviewing,
        dialogOpen: (id) => this.dialogs.has(id),
        onTabsChanged: () => {
          this.placePages();
          this.recalculateLayout();
          this.registry?.update();
          if (this.newTab?.openedWithoutTabs && this.tabs.count > 0) this.closeNewTabModal();
          for (const record of [...this.records.values()]) {
            if (record.active && !this.tabs.has(record.target.tabId)) record.tabClosed();
          }
          for (const [id, grab] of [...this.grabs]) {
            if (this.tabs.has(id)) continue;
            grab.dispose();
            this.grabs.delete(id);
          }
          if (this.renamingTab != null && !this.tabs.has(this.renamingTab)) this.renamingTab = null;
          for (const [id, watcher] of [...this.copyWatchers]) {
            if (this.tabs.has(id)) continue;
            watcher.dispose();
            this.copyWatchers.delete(id);
          }
        },
        onActiveState: (state) => {
          this.ensureCopyWatcher();
          const zoomed = Math.abs(state.zoom - this.lastZoom) > 0.001;
          if (zoomed && this.pageMenu?.kind !== "toolbar") this.showZoomHud(state.zoom);
          this.lastZoom = state.zoom;
          this.registry?.update();
        },
        requestRender: () => {
          this.render();
          this.scheduleResumeSave();
        },
      },
      this.defaultUrl,
    );
  }

  private lastZoom = 1;

  async start(): Promise<void> {
    if (process.platform === "darwin") app.dock?.hide();
    this.checkForUpdate();
    this.telemetry.launched();
    await this.loadDevtoolsSettings();
    this.settings.watch();
    if (!this.ctx.headless) this.openRoot();
    if (!this.partition) this.extensions = this.sessionExtensions();
    const restoreId = flagValue(this.argv, "--restore");
    const saved = restoreId ? loadSession(restoreId) : null;
    if (saved) this.restoreTabs(saved);
    else {
      const url = this.initialUrl() ?? (this.ctx.headless ? this.defaultUrl : null);
      if (url) this.tabs.create(url);
    }
    this.resumeId = restoreId ?? newResumeId();
    if (this.root?.resumeSupported) {
      this.saveResume();
      this.root.setResume(this.resumeArgs());
    }
    this.register();
    void this.findOwnPane();
    this.used();
    this.render();
  }

  private openRoot() {
    const { tty, env, cwd, launcher, resumeToken } = this.view;
    if (!tty) process.stdout.write(`\x1b]2;${this.marker}\x07`);
    this.root = createRoot({
      name: "terminal-browser",
      tty,
      pageScale: this.ctx.headless ? this.pageScale : undefined,
      sessionEnv: {
        ...env,
        ...renderEnv((key) => this.settings.get(key)),
        OSC7577_TOKEN: resumeToken,
      },
      focusClick: this.focusClickEnabled(),
      cwd,
      launcher: launcher ?? undefined,
      trackpadHelper: this.settings.trackpadHelper ?? undefined,
      onKey: (event) => this.handleKey(event),
      onResize: () => {
        // really?
        this.recalculateLayout();
        this.render();
      },
      onColors: () => this.render(),
      onFocus: (focused) => {
        this.terminalFocused = focused;
        if (!focused) return;
        this.extensions?.terminalFocused();
        this.telemetry.used();
      },
      onQuit: () => this.leave(),
      onExit: (code) => this.rootExited(code),
    });
    this.settings.setNoSuper(!this.root.info.kittyKeyboard);
    this.applyRenderSettings();
    this.recalculateLayout();
  }

  get attached(): boolean {
    return this.root !== null;
  }

  attach(view: ViewContext) {
    this.view = view;
    this.terminal = terminalOf(view.env);
    this.agentPanes = this.findAgentPanes();
    try {
      this.openRoot();
    } catch (error) {
      this.root = null;
      this.forgetView();
      this.view = this.ctx;
      throw error;
    }
    this.used();
    this.terminalFocused = true;
    this.extensions?.terminalFocused();
    zoomPages(this.pages(), this.root!.pageZoom);
    this.registry?.update();
    void this.findOwnPane();
    this.render();
  }

  detach() {
    if (!this.root || this.shuttingDown) return;
    this.root.stop();
  }

  private leave() {
    if (this.ctx.headless) this.detach();
    else this.shutdown();
  }

  private rootExited(code: number) {
    if (this.shuttingDown || !this.ctx.headless) {
      this.view.onClose(code);
      if (this.view !== this.ctx) this.ctx.onClose(code);
      return;
    }
    const zoom = this.root?.pageZoom ?? 1;
    this.root = null;
    zoomPages(this.pages(), 1 / zoom);
    this.forgetView();
    const { onClose } = this.view;
    this.view = this.ctx;
    this.registry?.update();
    this.used();
    onClose(code);
  }

  private forgetView() {
    this.terminal = null;
    this.ownPane = null;
    this.finding = null;
    this.layout = null;
    this.surfaceLayout = null;
    this.tabRects = null;
    for (const record of this.records.values()) record.dispose();
    this.records.clear();
    this.shownRecord = null;
    for (const grab of this.grabs.values()) grab.dispose();
    this.grabs.clear();
    for (const watcher of this.copyWatchers.values()) watcher.dispose();
    this.copyWatchers.clear();
    for (const tab of this.tabs.all()) tab.devtools = false;
    this.permissions.dismissAll();
    this.dialogs.dismissWhatOnlyAPersonCanAnswer();
    this.extensions?.viewClosed();
    this.settings.close();
    this.captureKeys = [];
    this.pageMenu = null;
    this.renamingTab = null;
    this.clearData = null;
    this.browserImport = null;
    this.findOpen = false;
    this.urlEditOpen = false;
    this.palette = null;
    this.newTab = null;
    this.zoomHud = null;
    this.download = null;
    this.toast = null;
    this.profiling = false;
  }

  private findAgentPanes(): AgentPaneFinder {
    const { env, cwd } = this.view;
    return new AgentPaneFinder({
      terminal: this.terminal,
      parentTty: flagValue(this.argv, "--parent-tty"),
      cwd,
      self: () => this.findOwnPane(),
      embedded: embeddedAgent(env.TERMINAL_BROWSER_AGENT_BRIDGE, env.TERMINAL_BROWSER_AGENT_TOKEN),
    });
  }

  private pages(): Page[] {
    return this.tabs.all().flatMap((tab) => tab.page ?? []);
  }

  private placePages() {
    if (!this.extensions) return;
    for (const tab of this.tabs.all()) tab.page?.setTab(this.extensions.viewTab(tab));
  }

  private createHeadlessPage(tab: Tab): Page | null {
    if (!this.ctx.headless) return null;
    const { partition, proxy, preload, clipboardRead } = this.pageOptions();
    return createPage({
      src: tab.url,
      partition: partition ?? undefined,
      proxy: proxy ?? undefined,
      preload,
      clipboardRead,
      ...(this.extensions ? { extensions: this.extensions.extensions, tab: this.extensions.viewTab(tab) } : {}),
      size: this.ctx.headless.viewport,
      screen: {
        width: Math.max(HEADLESS_SCREEN.width, this.ctx.headless.viewport.width),
        height: Math.max(HEADLESS_SCREEN.height, this.ctx.headless.viewport.height),
      },
      scale: this.pageScale,
      zoomFactor: this.root?.pageZoom ?? 1,
      background: nativeTheme.shouldUseDarkColors ? DARK_BACKGROUND : LIGHT_BACKGROUND,
      onChange: (state) => this.tabActions.state(tab.id, state),
      onOpenWindow: (details) => this.tabActions.openWindow(tab.id, details),
      onPermissionRequest: (request) => this.tabActions.permissionRequest(tab.id, request),
      onPermissionCheck: (check) => this.tabActions.permissionCheck(check),
      onDialog: (request) => this.answerWithoutView(tab.id, request),
      onClose: () => this.tabActions.closed(tab.id),
    });
  }

  // CDP can answer alert and confirm, but it never sees prompt or beforeunload here, so
  // without a view those two would block the page for good
  private answerWithoutView(id: number, request: DialogRequest): Promise<DialogAnswer> {
    if (request.type === "beforeunload") return Promise.resolve({ accepted: true });
    if (request.type === "prompt") return Promise.resolve({ accepted: false });
    return this.dialogs.request(id, request);
  }

  private used() {
    if (!this.ctx.headless) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = this.root ? null : setTimeout(() => this.shutdown(), HEADLESS_IDLE_MS);
  }

  private register() {
    this.registry = new Registry({
      key: this.ctx.key,
      tty: () => this.view.tty ?? (this.ctx.headless ? null : callerTty().path),
      where: async () => {
        const pane = await this.findOwnPane();
        return {
          terminal: this.terminal?.name ?? null,
          tab: pane?.tab ?? null,
          pane: pane?.id ?? null,
          headless: this.ctx.headless !== null,
          attached: this.root !== null,
        };
      },
      splitDir: splitDirection(flagValue(this.argv, "--split-dir")),
      parentTty: flagValue(this.argv, "--parent-tty"),
      state: () => this.tabs.activeState ?? this.fallbackState,
      openTab: (url, cwd) =>
        this.tabs.create(url ? normalizeUrl(url, cwd, this.searchUrl()) : this.defaultUrl).id,
      activateTab: (id) => {
        if (!this.tabs.has(id) || this.activeRecord()?.reviewing) return false;
        this.tabs.activate(id);
        return true;
      },
      closeTab: (id) => {
        if (!this.tabs.has(id)) return false;
        this.closeTab(id);
        return true;
      },
      agentTouch: (id) => this.tabs.touchAgentControl(id),
      agentRelease: () => this.tabs.releaseAgentControl(),
      viewport: () =>
        this.root ? { width: this.root.info.width, height: this.root.info.height } : (this.ctx.headless?.viewport ?? null),
      tabs: () => this.tabs.registryView(),
      targets: () => this.tabs.targets(),
      clearBrowsingData: (kinds) => this.clearBrowsingData(kinds),
      used: () => this.used(),
      close: () => this.shutdown(),
    });
    this.registry.setCdpPort(this.ctx.cdpPort);
  }

  private findOwnPane(): Promise<Pane | null> {
    if (this.ownPane) return Promise.resolve(this.ownPane);
    this.finding ??= (
      this.terminal?.getCurrentPane?.({ tty: this.view.tty ?? null, cwd: this.view.cwd }) ?? Promise.resolve(null)
    )
      .catch(() => null)
      .then((pane) => {
        this.ownPane = pane;
        this.finding = null;
        return pane;
      });
    return this.finding;
  }

  private get keymap() {
    return this.settings.keymap;
  }

  private searchUrl(): SearchUrl {
    return searchUrlFor(this.settings.get("search.engine"));
  }

  private searchEngineName(): string | null {
    return engineBySearch(this.settings.get("search.engine"))?.name ?? null;
  }

  private async closeOrShutdown(id: number) {
    const handle = tabHandle(this.tabs.get(id));
    if (handle) {
      this.closing.add(id);
      const closed = await handle.requestClose();
      this.closing.delete(id);
      const previous = this.activeBeforeLeaveQuestion.get(id);
      this.activeBeforeLeaveQuestion.delete(id);
      if (!closed) return;
      if (previous !== undefined && this.tabs.active?.id === id && this.tabs.has(previous)) this.tabs.activate(previous);
    }
    if (this.tabs.count <= 1) this.shutdown();
    else this.closeTab(id);
  }

  private restoreTabs(saved: SavedSession) {
    const created = saved.tabs.map((entry) => {
      const tab = this.tabs.create(entry.url, false);
      tab.customTitle = entry.customTitle;
      tab.state = { ...tab.state, title: entry.title };
      return tab;
    });
    this.tabs.activate(created[saved.active]!.id);
  }

  private resumeArgs(): string[] {
    const kept = this.argv.filter(
      (arg) => arg === "--transparent" || arg === "--allow-clipboard-read" || arg.startsWith("--ssh="),
    );
    return [...kept, `--restore=${this.resumeId}`];
  }

  private scheduleResumeSave() {
    if (this.resumeSave || this.shuttingDown || !this.root?.resumeSupported) return;
    this.resumeSave = setTimeout(() => {
      this.resumeSave = null;
      this.saveResume();
    }, 300);
  }

  private saveResume(force = false) {
    const all = this.tabs.all();
    if (all.length === 0) return;
    const session: SavedSession = {
      tabs: all.map((tab) => ({ url: tab.state.url || tab.url, title: tab.state.title, customTitle: tab.customTitle })),
      active: Math.max(0, all.findIndex((tab) => tab.id === this.tabs.active?.id)),
    };
    const json = JSON.stringify(session);
    if (json === this.resumeSaved && !force) return;
    try {
      saveSession(this.resumeId, session);
      this.resumeSaved = json;
    } catch (error) {
      // fixme: placeholder copy
      process.stderr.write(`terminal-browser: could not save tabs for resume: ${error}\n`);
    }
  }

  private sessionExtensions(): SessionExtensions {
    return new SessionExtensions(this.ctx.key, {
      tabs: this.tabs,
      attached: () => this.attached,
      openTab: (url, { active, openerId }) => this.tabs.create(this.newTabAddress(url), active, undefined, openerId),
      closeTab: (id) => void this.closeOrShutdown(id),
      activate: () => {
        if (!this.overlayOpen()) this.refocusPage();
      },
      blurPage: () => this.blurToOverlay(),
      openPage: (url) => this.openExtensionPage(url),
      notify: (notification) =>
        this.showToast(
          notification.title,
          "done",
          notification.message || undefined,
          notification.button ? { label: notification.button.label, run: notification.button.click } : undefined,
          notification.sticky ? null : NOTIFICATION_TOAST_MS,
        ),
      requestRender: () => {
        if (!this.overlayOpen()) this.setCaptureKeys(this.pageKeyCapture());
        this.render();
      },
      layoutChanged: () => this.recalculateLayout(),
      windowToken: this.ctx.env[LAUNCH_ENV] ?? null,
      splitWindow: (request) => this.openExtensionPane(request),
      focusTerminalPane: () => this.focusOwnPane(),
      closeWindow: () => this.shutdown(),
    });
  }

  private newTabAddress(url: string | null): string {
    return url === null ? (this.extensions?.extensions.newTabUrl() ?? this.defaultUrl) : this.resolveUrl(url);
  }

  private resolveUrl(input: string): string {
    const url = normalizeUrl(input, this.ctx.cwd, this.searchUrl());
    return internalHostOf(url) === "newtab" ? (this.extensions?.extensions.newTabUrl() ?? url) : url;
  }

  private async openExtensionPane(request: { url: string | null; token: string; focused: boolean }): Promise<boolean> {
    const from = this.terminal?.split ? await this.findOwnPane() : null;
    if (!this.terminal?.split || !from) return false;
    const argv = [...(request.url ? [request.url] : []), "--split-dir=right"];
    if (this.view.tty) argv.push(`--parent-tty=${this.view.tty}`);
    const opened = await launchPane({ terminal: this.terminal, from, env: this.view.env, argv, token: request.token, tty: this.view.tty ?? null });
    if (!opened) return false;
    if (!request.focused) await this.terminal.focusPane?.(from.id).catch(() => {});
    return true;
  }

  private async focusOwnPane() {
    const pane = this.terminal?.focusPane ? await this.findOwnPane() : null;
    if (!pane || !this.terminal?.focusPane) return;
    await this.terminal.focusPane(pane.id).catch(() => {});
    this.terminalFocused = true;
    this.extensions?.terminalFocused();
  }

  private openExtensionPage(url: string) {
    const base = url.startsWith(EXTENSIONS_PAGE) ? EXTENSIONS_PAGE : url;
    const existing = this.tabs.all().find((tab) => tab.state.url.startsWith(base));
    if (!existing) {
      this.tabs.create(url);
      return;
    }
    this.tabs.activate(existing.id);
    if (existing.state.url !== url) tabHandle(existing)?.loadURL(url);
  }

  shutdown(code = 0, terminalClosed = false) {
    if (this.shuttingDown) return;
    if (this.resumeSave) clearTimeout(this.resumeSave);
    this.resumeSave = null;
    if (this.root?.resumeSupported) {
      if (terminalClosed) this.saveResume(true);
      else removeSession(this.resumeId);
    }
    this.shuttingDown = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.releaseTunnel?.();
    for (const record of this.records.values()) record.dispose();
    this.records.clear();
    this.shownRecord = null;
    this.registry?.dispose();
    this.registry = null;
    this.settings.dispose();
    try {
      this.recentUrls.flush();
    } catch {}
    this.extensions?.dispose();
    this.extensions = null;
    this.tabs.stopAll();
    if (this.root) this.root.stop(code, { terminalClosed });
    else this.ctx.onClose(code);
  }

  appWillExit() {
    this.appExiting = true;
  }

  nudgeResize() {
    this.root?.nudgeResize();
  }

  private pageOptions() {
    return {
      partition: this.partition,
      proxy: this.socksPort ? `socks5://127.0.0.1:${this.socksPort}` : null,
      preload: this.browserPreload,
      clipboardRead: this.sessionFlags.clipboardRead,
    };
  }

  private tabViews(): TabView[] {
    const active = this.tabs.active;
    return this.tabs.all().map((tab) => ({
      id: tab.id,
      url: tab.url,
      ref: tab.ref,
      page: tab.page,
      active: tab.id === active?.id,
      extensions: this.extensions?.extensions ?? null,
      tab: this.extensions?.viewTab(tab) ?? null,
      agentControlled: tab.agentControlAt != null,
      rect: tab.devtools ? this.tabRects!.docked : this.tabRects!.plain,
      ...this.pageOptions(),
      transparent:
        tab.page === null &&
        (tab.transparent || this.sessionFlags.transparent || this.settings.get("window.transparent") === "on"),
    }));
  }

  private devtoolsView(): DevtoolsView | null {
    if (!this.tabs.active?.devtools) return null;
    return { dock: this.devtoolsDockSide, panel: this.devtoolsPanel };
  }

  private readonly tabActions: TabActions = {
    state: (id, state) => {
      this.tabs.stateChanged(id, state);
      this.describeVisit(state);
    },
    openWindow: (id, details) => this.tabs.openWindow(id, details),
    contextMenu: (id, params) => this.tabs.contextMenu(id, params),
    download: (progress) => this.showDownload(progress),
    pointer: (id, event) => {
      if (id === this.tabs.active?.id) this.activeRecord()?.pointerSample(event);
      if (event.kind === "down") this.extensions?.pagePointer();
    },
    permissionRequest: (id, request) => this.permissions.request(id, request),
    permissionCheck: (check) => this.permissions.check(check),
    closed: (id) => {
      if (this.appExiting || !this.tabs.has(id) || this.closing.has(id)) return;
      if (this.tabs.count <= 1) this.tabs.create(START_URL);
      this.closeTab(id);
    },
    dialog: (id, request) => {
      const answer = this.dialogs.request(id, request);
      const active = this.tabs.active;
      if (request.type === "beforeunload" && this.closing.has(id) && active && id !== active.id) {
        this.activeBeforeLeaveQuestion.set(id, active.id);
        this.tabs.activate(id);
      }
      return answer;
    },
  };

  private closeTab(id: number) {
    this.permissions.closed(id);
    this.dialogs.closed(id);
    this.tabs.close(id);
  }

  private async deviceAccess(device: MediaDevice): Promise<boolean> {
    if (process.platform !== "darwin") return true;
    const status = systemPreferences.getMediaAccessStatus(device);
    if (status === "granted") return true;
    if (status === "not-determined") return systemPreferences.askForMediaAccess(device);
    const pane = device === "camera" ? "Privacy_Camera" : "Privacy_Microphone";
    this.showToast(
      device === "camera"
        ? "Camera access is turned off for this terminal in macOS System Settings"
        : "Microphone access is turned off for this terminal in macOS System Settings",
      "alert",
      `Note: enabling access gives every program that runs inside this terminal ${device} capability, not just terminal-browser`,
      {
        label: "Open System Settings",
        run: () =>
          void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`),
      },
      null,
    );
    return false;
  }

  private render() {
    if (!this.root || !this.layout) return;
    if (this.tabs.count === 0 && !this.overlayOpen()) queueMicrotask(() => this.reopenNewTabIfEmpty());
    const root = this.root;
    const tab = this.tabs.active;
    const tabRows = this.tabs.view(this.renamingTab, (shown) => this.shownUrl(shown));
    root.render(
      <>
        <TerminalTitle text={tab ? this.tabs.label(tab) : ""} show={(text) => root.setTitle(text)} />
        <Chrome
          state={this.shownState()}
          actions={this.actions}
          layout={this.layout}
          colors={this.root.info.colors}
          findOpen={this.findOpen}
          agentGlow={this.settings.get("agent.glow") === "on"}
          tabScroll={this.settings.get("tabs.scroll") === "on"}
          tabs={
            this.view.env.TERMINAL_BROWSER_NO_AGENT_INDICATOR === "1"
              ? tabRows.map((tab) => ({ ...tab, agentControlled: false }))
              : tabRows
          }
          newTab={
            this.newTab
              ? this.newTabView(this.newTab)
              : null
          }
          urlEdit={this.urlEditOpen}
          urlText={this.urlText}
          keyword={this.keyword.view()}
          zoomHud={this.zoomHud}
          download={this.download}
          toast={this.toast}
          palette={
            this.palette
              ? {
                index: Math.min(this.palette.index, Math.max(0, this.filteredPalette().length - 1)),
                items: this.filteredPalette().map(({ id, label, shortcut }) => ({
                  id,
                  label,
                  shortcut,
                })),
              }
              : null
          }
          pageMenu={this.pageMenuView()}
          extensions={this.extensions?.view(this.surfaceLayout?.scale ?? 1, this.settings.get("toolbar.extensions") === "on") ?? null}
          permissionPrompt={this.tabs.active ? this.permissions.view(this.tabs.active.id) : null}
          dialog={this.tabs.active ? this.dialogs.view(this.tabs.active.id) : null}
          settings={this.settings.view()}
          clearData={
            this.clearData
              ? {
                checked: BROWSING_DATA_KINDS.filter((kind) => this.clearData!.checked.has(kind)),
                clearing: this.clearData.clearing,
              }
              : null
          }
          browserImport={this.importView()}
          dividerEngaged={this.dividerHover || this.dividerDragging}
          record={this.activeRecord()?.view() ?? null}
          recordSurface={this.activeRecord()?.surface ?? null}
          tabViews={this.tabViews()}
          tabActions={this.tabActions}
          devtools={this.devtoolsView()}
          profiling={this.profiling}
          grabActive={this.activeGrab()?.active ?? false}
          env={this.view.env}
          displayScale={this.root.displayScale}
          onKeyCapture={this.captureKeys.length > 0 ? this.captureKey : undefined}
        />
      </>,
    );
  }

  private readonly actions: ChromeActions = {
    back: () => this.tabs.activeHandle?.back(),
    forward: () => this.tabs.activeHandle?.forward(),
    reload: () => {
      this.activeRecord()?.reloaded();
      this.tabs.activeHandle?.reload();
    },
    urlEdit: () => this.openUrlEdit(),
    tabMute: (id) => {
      const tab = this.tabs.get(id);
      tabHandle(tab)?.setAudioMuted(!tab!.state.muted);
    },
    permissionDecide: (decision) => {
      const tab = this.tabs.active;
      if (tab) this.permissions.decide(tab.id, decision);
    },
    dialogAnswer: (accepted, text) => {
      const tab = this.tabs.active;
      if (tab) this.dialogs.answer(tab.id, accepted, text);
    },
    dialogText: (text) => {
      const tab = this.tabs.active;
      if (tab) this.dialogs.type(tab.id, text);
    },
    toastDismiss: () => {
      this.toast = null;
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = null;
      this.render();
    },
    clearDataToggle: (kind) => {
      const dialog = this.clearData;
      if (!dialog || dialog.clearing) return;
      if (dialog.checked.has(kind)) dialog.checked.delete(kind);
      else dialog.checked.add(kind);
      this.render();
    },
    clearDataConfirm: () => void this.confirmClearData(),
    clearDataCancel: () => this.closeClearData(),
    importPickBrowser: (id) => this.pickImportBrowser(id),
    importPickProfile: (id) => {
      if (!this.browserImport || this.browserImport.importing) return;
      this.browserImport.profile = id;
      this.browserImport.failure = null;
      this.render();
    },
    importConfirm: () => void this.confirmImport(),
    importCancel: () => this.closeImport(),
    importOpenPrivacySettings: () => void shell.openExternal(FULL_DISK_ACCESS_SETTINGS),
    urlEditCancel: () => this.closeUrlEdit(),
    urlSubmit: (text) => {
      if (this.keyword.active) {
        this.keyword.enter(0, "currentTab");
        this.closeUrlEdit();
        return;
      }
      this.closeUrlEdit();
      if (text.trim()) this.tabs.activeHandle?.loadURL(this.resolveInput(text));
    },
    urlInput: (text) => {
      this.urlText = this.keyword.type(text);
      this.refreshAddressCapture();
      this.render();
    },
    keywordPick: (index) => {
      this.keyword.enter(index, this.newTab ? "newForegroundTab" : "currentTab");
      if (this.newTab) this.closeNewTabModal();
      else this.closeUrlEdit();
    },
    keywordRemove: (index) => this.keyword.remove(index),
    findChange: (text) => this.tabs.activeHandle?.find(text),
    findNext: (forward) => this.tabs.activeHandle?.findNext(forward),
    findClose: () => this.closeFind(),
    paletteQuery: (text) => {
      if (!this.palette) return;
      this.palette.query = text;
      this.palette.index = 0;
      this.render();
    },
    paletteRun: (index) => this.runPalette(index),
    profileStop: () => void this.toggleProfile(),
    paletteClose: () => this.closePalette(),
    tabSwitch: (id) => this.tabs.activate(id),
    tabClose: (id) => void this.closeOrShutdown(id),
    tabMove: (id, index) => this.tabs.move(id, index),
    tabNew: () => this.openNewTabModal(),
    tabMenu: () => this.toggleToolbarMenu(),
    tabContextMenu: (id, x, y) => this.openTabMenu(id, x, y),
    tabRenameSubmit: (id, title) => {
      if (this.renamingTab !== id) return;
      this.tabs.rename(id, title);
      this.closeTabRename();
    },
    grab: () => void this.toggleGrab(),
    newTabQuery: (text) => this.newTabQuery(text),
    newTabSubmit: (text) => {
      if (!text.trim()) return this.dismissNewTabModal();
      this.tabs.create(this.resolveInput(text));
      this.closeNewTabModal();
    },
    newTabPick: (index) => this.pickNewTab(index),
    newTabCancel: () => this.dismissNewTabModal(),
    devtoolsDividerHover: (hovering) => {
      this.dividerHover = hovering;
      this.render();
    },
    devtoolsDividerDrag: (event) => {
      const page = this.layout?.page;
      const devtools = this.layout?.devtools;
      if (!page || !devtools) return;
      if (event.phase === "start") {
        this.dividerDragging = true;
        this.render();
      }
      if (event.phase === "move") {
        this.devtoolsFraction = dividerFraction(page, devtools, event.x, event.y);
        const now = Date.now();
        if (now - this.dividerRenderAt > 50) {
          this.dividerRenderAt = now;
          this.recalculateLayout();
          this.render();
        }
      }
      if (event.phase === "end") {
        this.dividerDragging = false;
        this.saveDevtoolsSettings();
        this.recalculateLayout();
        this.render();
      }
    },
    devtoolsAction: (action) => {
      if (action === "close") this.closeDevtools();
      else this.setDevtoolsDockSide(action === "dock-bottom" ? "bottom" : "right");
    },
    pageMenuAction: (id) => this.runPageMenu(id),
    pageMenuClose: () => this.closePageMenu(),
    pageMenuZoom: (direction) => this.applyZoom(direction),
    settings: this.settings.actions,
    extensions: this.extensionActions(),
    record: this.recordActions(),
  };

  private extensionActions(): ExtensionActions {
    return {
      click: (id) => this.extensions?.clickAction(id),
      contextMenu: (id, x, y) => {
        void this.openActionMenu(id, x, y);
      },
      setOnToolbar: (id, onToolbar) => this.extensions?.setOnToolbar(id, onToolbar),
      toggleMenu: () => this.extensions?.toggleMenu(),
      menuHover: (index) => this.extensions?.hoverMenu(index),
      openManager: () => this.extensions?.openManager(),
      popupClose: () => this.extensions?.closeActionPopup(),
      popupWindowClose: (id) => void this.extensions?.closePopupWindow(id),
      popupWindowFocus: (id) => this.extensions?.focusPopupWindow(id),
      sidePanelClose: () => this.extensions?.closeSidePanel(),
      sidePanelDividerDrag: (event) => {
        const panel = this.layout?.sidePanel;
        const scale = this.root?.displayScale;
        if (!panel || !scale) return;
        this.sidePanelCssWidth = (panel.x + panel.width - event.x) / scale;
        const now = Date.now();
        if (event.phase === "move" && now - this.dividerRenderAt < 50) return;
        this.dividerRenderAt = now;
        this.recalculateLayout();
        if (event.phase === "end" && this.layout?.sidePanel) {
          this.sidePanelCssWidth = Math.round(this.layout.sidePanel.width / scale);
          try {
            setSidePanelWidth(this.sidePanelCssWidth);
          } catch {}
        }
        this.render();
      },
      answerPrompt: (accepted) => this.extensions?.answerPrompt(accepted),
      promptFullyShown: (key, shown) => this.extensions?.promptFullyShown(key, shown),
      openWindow: (details) => {
        const url = extensionWindowOpenUrl(details.url);
        if (!url) return "deny";
        this.extensions?.closeActionPopup();
        this.tabs.create(url, details.disposition !== "background-tab");
        return "deny";
      },
    };
  }

  private async openActionMenu(extensionId: string, x: number, y: number) {
    const items = (await this.extensions?.actionMenuItems(extensionId)) ?? [];
    if (this.modalOpen()) return;
    this.extensions?.toggleMenu(false);
    this.extensions?.closeActionPopup();
    this.pageMenu = { kind: "action", x, y, extensionId, items };
    this.render();
  }

  private openSettings() {
    if (this.palette || this.newTab || this.urlEditOpen || this.clearData || this.browserImport) return;
    this.closePageMenu();
    this.settings.open();
  }

  private enterOverlay(captureKeys: string[]) {
    this.blurToOverlay();
    this.setCaptureKeys(captureKeys);
  }

  private leaveOverlay() {
    this.setCaptureKeys(this.pageKeyCapture());
    this.refocusPage();
  }

  /** the record session lives with its tab; the active tab's session gets the UI and input */
  private activeRecord(): RecordSession | null {
    const tab = this.tabs.active;
    return tab ? this.records.get(tab.id) ?? null : null;
  }

  private reconcileRecord() {
    const current = this.activeRecord();
    if (this.shownRecord === current) return;
    const previous = this.shownRecord;
    this.shownRecord = current;
    if (previous?.active) previous.suspended();
    current?.resumed();
    this.syncRecordLayout();
  }

  private recordActions(): RecordActions {
    const active = () => this.activeRecord()?.actions;
    return {
      trackDrag: (event) => active()?.trackDrag(event),
      trimDrag: (edge, event) => active()?.trimDrag(edge, event),
      seek: (tMs) => active()?.seek(tMs),
      playToggle: () => active()?.playToggle(),
      stop: () => active()?.stop(),
      complete: () => active()?.complete(),
      discard: () => active()?.discard(),
      canvasDrag: (event) => active()?.canvasDrag(event),
      canvasWheel: (event) => active()?.canvasWheel(event),
      canvasMove: (event) => active()?.canvasMove(event),
      toolbarDrag: (event) => active()?.toolbarDrag(event),
      setTool: (tool) => active()?.setTool(tool),
      setColor: (color) => active()?.setColor(color),
      beginCrop: (scope) => active()?.beginCrop(scope),
      toggleCropMenu: () => active()?.toggleCropMenu(),
      closeCropMenu: () => active()?.closeCropMenu(),
      snapshot: () => active()?.snapshot(),
      dismissShot: (tMs) => active()?.dismissShot(tMs),
      textChange: (text) => active()?.textChange(text),
      textSubmit: (text) => active()?.textSubmit(text),
    };
  }

  private recordTarget(tab: Tab): RecordTarget {
    return {
      tabId: tab.id,
      handle: () => {
        const handle = tab.ref.current;
        if (!handle) throw new Error(`tab ${tab.id} is gone`);
        return handle;
      },
    };
  }

  private async startRecording() {
    if (this.recordStarting) return;
    const tab = this.tabs.active;
    if (!tab || !tab.ref.current || !this.root || this.records.has(tab.id)) return;
    const root = this.root;
    const whenActive = (fn: () => void) => () => {
      if (this.tabs.active?.id === tab.id) fn();
    };
    this.recordStarting = true;
    try {
      const session = await RecordSession.create(
        {
          root,
          layout: () => this.layout,
          canvasRect: () => {
            const surface = this.surfaceLayout!;
            return { x: surface.x, y: surface.y, width: surface.width, height: surface.height };
          },
          page: () => ({ url: tab.state.url, title: tab.state.title }),
          fontFile: () => bundledFontPath(),
          requestRender: () => this.render(),
          blurToOverlay: whenActive(() => this.blurToOverlay()),
          reviewStarted: whenActive(() => this.syncRecordLayout()),
          refocusPage: whenActive(() => this.refocusPage()),
          setCaptureKeys: (keys) => {
            if (keys.length === 0 || this.tabs.active?.id === tab.id) this.setCaptureKeys(keys);
          },
          setClipboard: (text) => root.setClipboard(text),
          toast: (name, state, detail) => this.showToast(name, state, detail),
          finished: () => {
            this.records.delete(tab.id);
            if (this.shownRecord?.target.tabId === tab.id) this.shownRecord = null;
            this.syncRecordLayout();
          },
          isRecordKey: (event) => this.keymap.match(event) === "record.toggle",
          recordKeyLabel: () => this.keymap.label("record.toggle"),
        },
        this.recordTarget(tab),
      );
      this.records.set(tab.id, session);
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : String(error), "failed");
      return;
    } finally {
      this.recordStarting = false;
    }
    this.reconcileRecord();
  }

  private syncRecordLayout() {
    this.recalculateLayout();
    this.render();
  }

  private handleKey(event: EngineKeyEvent): boolean {
    const handle = this.tabs.activeHandle;
    if (event.kind === "release") return false;
    if (this.settings.recording) {
      this.settings.recordKey(event);
      return true;
    }
    const command = this.keymap.match(event);
    const devSocket = this.view.env.TERMINAL_BROWSER_DEV_SOCKET;
    if (devSocket && !command && event.mods.ctrl && event.mods.shift && event.key === "e") {
      this.requestDevReload(devSocket);
      return true;
    }
    if (command === "quit") {
      this.leave();
      return true;
    }
    const { ctrl, alt, shift, super: sup } = event.mods;
    if (process.platform === "linux" && ctrl && !alt && !shift && !sup && event.key === "c") {
      this.showToast("ctrl+q to quit", "alert");
      return true;
    }
    if (this.pageMenu) {
      if (this.pageMenuKey(event)) return true;
      this.closePageMenu();
      if (event.key === "escape") return true;
    }
    if (this.extensions?.handleKey(event)) return true;
    if (this.extensions?.closeOnEscape(event)) return true;
    if (this.settings.isOpen) {
      if (event.key === "escape" || command === "settings.open") this.settings.close();
      return true;
    }
    if (this.clearData) {
      if (event.key === "escape") this.closeClearData();
      else if (event.key === "enter") void this.confirmClearData();
      return true;
    }
    if (this.browserImport) {
      if (event.key === "escape") this.closeImport();
      else if (event.key === "enter") void this.confirmImport();
      return true;
    }
    if (this.palette) {
      const step = listStep(event);
      if (event.key === "escape" || command === "palette") {
        this.closePalette();
      } else if (step) {
        const count = this.filteredPalette().length;
        if (count > 0) {
          this.palette.index = (this.palette.index + step + count) % count;
          this.render();
        }
      } else if (event.key === "enter") this.runPalette();
      return true;
    }
    if ((this.newTab || this.urlEditOpen) && this.keywordKey(event)) return true;
    if (this.newTab?.browsing) {
      const browsing = this.newTab.browsing;
      const step = listStep(event);
      if (event.key === "escape") this.stopBrowsingHistory();
      else if (step) {
        const count = this.browseRows(browsing.filter).length;
        if (count > 0) {
          browsing.index = (browsing.index + step + count) % count;
          this.render();
        }
      } else if (event.key === "enter") this.pickNewTab(browsing.index);
      else this.typeBeforeNewTabInput(event);
      return true;
    }
    if (this.newTab) {
      const session = this.newTab;
      const step = listStep(event);
      if (event.key === "escape") this.dismissNewTabModal();
      else if (step) {
        const count = this.newTabResults(session).length;
        if (count > 0) {
          session.index =
            step > 0
              ? session.index >= count - 1
                ? -1
                : session.index + 1
              : session.index <= -1
                ? count - 1
                : session.index - 1;
          this.render();
        }
      } else if (event.key === "enter") {
        if (session.index >= 0) this.pickNewTab(session.index);
        else this.actions.newTabSubmit(session.query);
      } else this.typeBeforeNewTabInput(event);
      return true;
    }
    if (this.urlEditOpen) {
      if (event.key === "escape") this.closeUrlEdit();
      return true;
    }
    if (this.renamingTab != null) {
      if (event.key === "escape") this.closeTabRename();
      return true;
    }
    const asking = this.tabs.active;
    if (asking && this.dialogs.has(asking.id)) {
      if (event.key === "enter" || event.key === "escape") this.dialogs.answer(asking.id, event.key === "enter");
      else if (command) this.runCommand(command);
      return true;
    }
    const prompted = this.tabs.active;
    if (event.key === "escape" && prompted && this.permissions.hasPending(prompted.id)) {
      this.permissions.decide(prompted.id, "dismiss");
      return true;
    }
    if (!this.findOpen && this.activeRecord()?.handleKey(event)) return true;
    if (event.key === "escape" && this.findOpen) {
      this.closeFind();
      return true;
    }
    if (event.key === "enter" && this.findOpen) {
      handle?.findNext(!event.mods.shift);
      return true;
    }
    if (command) {
      this.runCommand(command);
      return true;
    }
    const extensions = this.extensions;
    const recordingShortcuts = this.tabs.activeState?.url.startsWith(`${EXTENSIONS_PAGE}/shortcuts`) ?? false;
    if (extensions && !this.findOpen && !recordingShortcuts && extensions.handleShortcut(event)) return true;
    if (process.platform === "linux" && !sup && event.key.toLowerCase() === "c" && (ctrl ? shift && !alt : alt && !shift)) {
      handle?.copySelection();
      return true;
    }
    return false;
  }

  private runCommand(id: CommandId) {
    this.telemetry.used();
    const handle = this.tabs.activeHandle;
    switch (id) {
      case "quit":
        this.leave();
        return;
      case "palette":
        this.openPalette();
        return;
      case "settings.open":
        this.openSettings();
        return;
      case "tab.new":
        if (!this.activeRecord()?.reviewing) this.openNewTabModal();
        return;
      case "tab.close": {
        const tab = this.tabs.active;
        if (tab && !this.activeRecord()?.reviewing) void this.closeOrShutdown(tab.id);
        return;
      }
      case "tab.duplicate":
      case "tab.copyLink":
      case "tab.rename": {
        const tab = this.tabs.active;
        if (tab && !this.activeRecord()?.reviewing) this.runTabMenu(tab.id, id);
        return;
      }
      case "tab.next":
        this.activateAdjacentTab(1);
        return;
      case "tab.previous":
        this.activateAdjacentTab(-1);
        return;
      case "url.edit":
        this.openUrlEdit();
        return;
      case "find":
        this.openFind();
        return;
      case "page.reload":
        this.activeRecord()?.reloaded();
        handle?.reload();
        return;
      case "page.back":
        handle?.back();
        return;
      case "page.forward":
        handle?.forward();
        return;
      case "devtools.toggle":
        this.toggleDevtools();
        return;
      case "devtools.console":
        this.toggleDevtoolsConsole();
        return;
      case "record.toggle": {
        const record = this.activeRecord();
        if (!record) void this.startRecording();
        else if (record.reviewing) record.actions.complete();
        else record.actions.stop();
        return;
      }
      case "grab.toggle":
        void this.toggleGrab();
        return;
      case "data.clear":
        this.openClearData();
        return;
      case "history.open":
        this.openNewTabModal();
        this.browseHistory(true);
        return;
      case "data.import":
        this.openImport();
        return;
      case "toolbar.toggle":
        this.toolbarShown = !this.toolbarShown;
        this.recalculateLayout();
        this.render();
        return;
      case "zoom.in":
        this.applyZoom(1);
        return;
      case "zoom.out":
        this.applyZoom(-1);
        return;
      case "zoom.reset":
        this.applyZoom(0);
        return;
      case "ui.zoom.in":
        this.zoomUi(1);
        return;
      case "ui.zoom.out":
        this.zoomUi(-1);
        return;
      case "ui.zoom.reset":
        this.zoomUi(0);
        return;
    }
  }

  private applyZoom(direction: ZoomDirection) {
    this.tabs.activeHandle?.zoom(direction);
  }

  private uiZoom = 1;

  private zoomUi(direction: ZoomDirection) {
    const step = 1.1;
    const next = direction === 0 ? 1 : this.uiZoom * (direction > 0 ? step : 1 / step);
    this.uiZoom = Math.min(3, Math.max(0.5, Number(next.toFixed(3))));
    this.recalculateLayout();
    this.render();
  }

  private showZoomHud(factor: number) {
    this.zoomHud = factor;
    if (this.zoomHudTimer) clearTimeout(this.zoomHudTimer);
    this.zoomHudTimer = setTimeout(() => {
      this.zoomHud = null;
      this.zoomHudTimer = null;
      this.render();
    }, 1500);
    this.render();
  }

  private showDownload(progress: DownloadProgress) {
    const percent =
      progress.total > 0 ? Math.round((progress.received / progress.total) * 100) : null;
    if (
      this.download?.state === progress.state &&
      this.download.name === progress.name &&
      this.download.percent === percent
    ) {
      return;
    }
    this.download = { name: progress.name, percent, state: progress.state };
    if (this.downloadTimer) clearTimeout(this.downloadTimer);
    this.downloadTimer =
      progress.state === "progressing"
        ? null
        : setTimeout(() => {
          this.download = null;
          this.downloadTimer = null;
          this.render();
        }, 4000);
    this.render();
  }

  private showToast(
    text: string,
    state: "done" | "failed" | "alert",
    detail?: string,
    action?: ToastView["action"],
    durationMs: number | null = action ? 8000 : 2000,
  ) {
    this.toast = {
      text,
      detail,
      failed: state === "failed",
      alert: state === "alert",
      sticky: durationMs === null,
      action,
    };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer =
      durationMs === null
        ? null
        : setTimeout(() => {
            this.toast = null;
            this.toastTimer = null;
            this.render();
          }, durationMs);
    this.render();
  }

  private async toggleProfile() {
    if (!this.root) return;
    if (!this.profiling) {
      this.root.startProfile();
      this.profiling = true;
      this.render();
      return;
    }
    this.profiling = false;
    this.render();
    const exported = await this.root.stopProfile();
    if (!exported) {
      this.showToast("Nothing was recorded", "failed");
      return;
    }
    clipboard.writeText(exported);
    const root = this.root;
    this.showToast("Profile path copied to clipboard", "done", undefined, {
      label: "View profile",
      run: () => {
        this.toast = null;
        this.render();
        root.openDevtools("profiler");
      },
    });
  }

  private checkForUpdate() {
    if (this.release.version === "dev" || this.settings.get("updates.check") === "off") return;
    fetchLatestRelease(installedChannel(), AbortSignal.timeout(5000))
      .then((latest) => {
        if (latest.version === this.release.version) return;
        this.release.latest = latest.version;
        this.render();
      })
      .catch(() => {});
  }

  private applyRenderSettings() {
    const root = this.root;
    if (!root) return;
    const render = {
      maxFps: maxFps(this.settings.get("render.fps"), displayHz()),
      highlightTransmits: this.settings.get("render.transmitOutlines") === "on",
      frameEvents: this.settings.get("render.frameEvents") === "on",
      tiles: this.settings.get("render.tiles"),
      imageRate: imageRate(this.settings.get("render.imageRate")),
    };
    root.setRender(render);
    root.setLogFile(this.settings.get("debug.logFile") === "on" ? ENGINE_LOG_FILE : null);
    root.setFocusClick(this.focusClickEnabled());
  }

  private focusClickEnabled(): boolean {
    return this.settings.get("mouse.focusClick") === "on";
  }

  private blurToOverlay() {
    this.tabs.activeHandle?.blur();
  }

  private setCaptureKeys(keys: string[]) {
    if (keys.length === this.captureKeys.length && keys.every((key, i) => key === this.captureKeys[i])) return;
    this.captureKeys = keys;
    this.captureKey = cancelable((event: KeyEvent) => this.takeCapturedKey(event), keys);
    this.render();
  }

  private captureKey = cancelable((event: KeyEvent) => this.takeCapturedKey(event), []);

  private takeCapturedKey(event: KeyEvent) {
    const plain = !event.mods.shift && !event.mods.ctrl && !event.mods.alt && !event.mods.super;
    if (!plain || !this.captureKeys.includes(event.key)) return;
    event.preventDefault();
    this.handleKey(event);
  }

  private pageKeyCapture(): string[] {
    const keys = [...(this.findOpen ? ["enter"] : []), ...this.extensionKeyCapture()];
    const tab = this.tabs.active;
    return tab && this.dialogs.has(tab.id) ? [...keys, "escape"] : keys;
  }

  private extensionKeyCapture(): string[] {
    const extensions = this.extensions;
    if (!extensions) return [];
    if (extensions.menuOpen) return ["escape", "up", "down", "enter"];
    return extensions.popup ? ["escape"] : [];
  }

  private refocusPage() {
    const tab = this.tabs.active;
    if (tab && this.dialogs.has(tab.id)) return;
    tabHandle(tab)?.focus();
  }

  private toggleDevtools() {
    const tab = this.tabs.active;
    if (!tab) return;
    if (tab.devtools) this.closeDevtools();
    else this.openDevtools();
  }

  private toggleDevtoolsConsole() {
    const tab = this.tabs.active;
    if (!tab) return;
    if (tab.devtools) this.closeDevtools();
    else this.openDevtools("console");
  }

  private openDevtools(panel: string | null = null) {
    const tab = this.tabs.active;
    if (!tab || !this.root) return;
    tab.devtools = true;
    this.devtoolsPanel = panel;
    this.recalculateLayout();
    this.render();
  }

  private closeDevtools() {
    const tab = this.tabs.active;
    if (!tab?.devtools) return;
    tab.devtools = false;
    this.devtoolsPanel = null;
    this.recalculateLayout();
    this.render();
  }

  private setDevtoolsDockSide(dock: DevtoolsDock) {
    if (this.devtoolsDockSide === dock) return;
    this.devtoolsDockSide = dock;
    this.saveDevtoolsSettings();
    this.recalculateLayout();
    this.render();
  }

  private async loadDevtoolsSettings() {
    try {
      this.sidePanelCssWidth = sidePanelWidth() ?? DEFAULT_SIDE_PANEL_WIDTH;
    } catch {}
    try {
      const [row] = await store().db.select().from(settingsTable);
      if (!row) return;
      this.devtoolsDockSide = row.devtoolsDock;
      this.devtoolsFraction = clampDevtoolsFraction(row.devtoolsFraction);
    } catch { }
  }

  private saveDevtoolsSettings() {
    const row = {
      id: 1,
      devtoolsDock: this.devtoolsDockSide,
      devtoolsFraction: this.devtoolsFraction,
    };
    void store()
      .db.insert(settingsTable)
      .values(row)
      .onConflictDoUpdate({ target: settingsTable.id, set: row })
      .catch(() => { });
  }

  private async openPageMenu(params: Electron.ContextMenuParams) {
    const contents = this.tabs.activeHandle?.webContents;
    if (!contents) return;
    const extensionItems = (await this.extensions?.pageMenuItems(params)) ?? [];
    if (!this.surfaceLayout || contents.isDestroyed() || contents !== this.tabs.activeHandle?.webContents) return;
    if (this.modalOpen()) return;
    const scale = this.surfaceLayout.scale;
    this.pageMenu = {
      kind: "page",
      x: this.surfaceLayout.x + params.x * scale,
      y: this.surfaceLayout.y + params.y * scale,
      params,
      canCopyImage: canCopyImage(contents, params),
      extensionItems,
    };
    this.render();
  }

  private openClearData() {
    if (this.modalOpen()) return;
    this.closePageMenu();
    this.clearData = { checked: new Set(BROWSING_DATA_KINDS), clearing: false };
    this.enterOverlay(["enter"]);
    this.render();
  }

  private closeClearData() {
    if (!this.clearData || this.clearData.clearing) return;
    this.clearData = null;
    this.leaveOverlay();
    this.render();
  }

  private async confirmClearData() {
    const dialog = this.clearData;
    if (!dialog || dialog.clearing || dialog.checked.size === 0) return;
    dialog.clearing = true;
    this.render();
    let failure: unknown = null;
    try {
      await this.clearBrowsingData([...dialog.checked]);
    } catch (error) {
      failure = error;
    }
    dialog.clearing = false;
    this.closeClearData();
    if (failure) {
      this.showToast("Could not clear browsing data", "failed", failure instanceof Error ? failure.message : String(failure));
      return;
    }
    this.showToast("Browsing data cleared", "done", undefined, {
      label: "Reload page",
      run: () => {
        this.actions.toastDismiss();
        this.actions.reload();
      },
    });
  }

  private modalOpen(): boolean {
    return Boolean(
      this.palette || this.newTab || this.urlEditOpen || this.settings.isOpen || this.clearData || this.browserImport,
    );
  }

  private openImport() {
    if (!IMPORT_SUPPORTED || this.modalOpen()) return;
    this.closePageMenu();
    const sources = findSources();
    const first = sources[0];
    const dialog: BrowserImportState = {
      sources,
      browser: first?.browser.id ?? null,
      profile: first?.profiles[0]?.id ?? null,
      icons: new Map(),
      importing: false,
      failure: null,
    };
    this.browserImport = dialog;
    this.enterOverlay(["enter"]);
    this.render();
    for (const source of sources) {
      void browserIcon(source.browser).then((icon) => {
        if (!icon || this.browserImport !== dialog) return;
        dialog.icons.set(source.browser.id, icon);
        this.render();
      });
    }
  }

  private pickImportBrowser(id: string) {
    const dialog = this.browserImport;
    if (!dialog || dialog.importing) return;
    dialog.browser = id;
    dialog.profile = dialog.sources.find((source) => source.browser.id === id)?.profiles[0]?.id ?? null;
    dialog.failure = null;
    this.render();
  }

  private closeImport() {
    if (!this.browserImport || this.browserImport.importing) return;
    this.browserImport = null;
    this.leaveOverlay();
    this.render();
  }

  private importView(): ImportView | null {
    const dialog = this.browserImport;
    if (!dialog) return null;
    const source = dialog.sources.find((candidate) => candidate.browser.id === dialog.browser);
    return {
      browsers: dialog.sources.map(({ browser }) => ({
        value: browser.id,
        name: browser.name,
        logo: dialog.icons.get(browser.id) ?? null,
      })),
      browser: dialog.browser,
      profiles: (source?.profiles ?? []).map((profile) => ({ value: profile.id, name: profile.name, logo: null })),
      profile: dialog.profile,
      importing: dialog.importing,
      failure: dialog.failure,
    };
  }

  private async confirmImport() {
    const dialog = this.browserImport;
    if (!dialog || dialog.importing) return;
    // Granting Full Disk Access also reveals Safari's named profiles, which were unreadable before;
    // when it does, show them and let the user pick instead of importing the old selection.
    if (dialog.failure?.kind === "fullDiskAccess" && this.refreshImportProfiles(dialog)) return;
    const source = dialog.sources.find((candidate) => candidate.browser.id === dialog.browser);
    const profile = source?.profiles.find((candidate) => candidate.id === dialog.profile);
    if (!source || !profile) return;
    dialog.importing = true;
    dialog.failure = null;
    this.render();
    try {
      const summary = await importProfile(browsingSession(this.partition), source, profile);
      dialog.importing = false;
      this.closeImport();
      this.showImportSummary(source.browser.name, summary.sites);
    } catch (error) {
      dialog.importing = false;
      const kind: ImportFailure | "unknown" = error instanceof ImportError ? error.failure : "unknown";
      dialog.failure = { kind, detail: error instanceof Error ? error.message : String(error) };
      if (this.browserImport === dialog) this.render();
    }
  }

  private refreshImportProfiles(dialog: BrowserImportState): boolean {
    const profileIds = (sources: ImportSource[]) =>
      sources.find((candidate) => candidate.browser.id === dialog.browser)?.profiles.map((profile) => profile.id).join("\n");
    const before = profileIds(dialog.sources);
    dialog.sources = findSources();
    if (profileIds(dialog.sources) === before) return false;
    dialog.failure = null;
    this.render();
    return true;
  }

  private showImportSummary(browser: string, sites: number) {
    if (sites === 0) {
      this.showToast(`No sign-ins to import from ${browser}`, "alert");
      return;
    }
    this.showToast(`Imported sign-ins for ${sites} ${sites === 1 ? "site" : "sites"} from ${browser}`, "done", undefined, {
      label: "Reload page",
      run: () => {
        this.actions.toastDismiss();
        this.actions.reload();
      },
    });
  }

  private clearBrowsingData(kinds: BrowsingDataKind[]): Promise<void> {
    if (kinds.includes("history")) this.recentUrls.clear();
    return clearBrowsingData(browsingSession(this.partition), kinds);
  }

  private recentUrlsOn(): boolean {
    return this.settings.get("search.recentUrls") === "on";
  }

  private applyRecentSettings() {
    this.recentUrls.enabled = this.recentUrlsOn();
    this.recentUrls.setLimit(Number(this.settings.get("search.recentUrlsLimit")));
  }

  private describeVisit(state: WebViewState) {
    if (this.recentUrls.enabled) this.recentUrls.describe(state.url, state.title, state.favicon);
  }

  private newTabResults(session: NewTabState): NewTabItem[] {
    if (!session.query.trim()) return this.lastVisited();
    const history: NewTabItem[] = session.history
      ? [{ text: TAB_HISTORY_COPY.label, favicon: null, icon: "history", open: "browse" }]
      : [];
    const recent = session.recent.map(
      (match): NewTabItem => ({
        text: displayUrl(match.url),
        favicon: match.favicon,
        icon: /^https?:/.test(match.url) ? null : "file",
        open: { url: match.url },
      }),
    );
    const shown = new Set(recent.map((result) => result.text.toLowerCase()));
    const searches = session.suggestions
      .filter((text) => !shown.has(text.toLowerCase()))
      .map((text): NewTabItem => ({ text, favicon: null, icon: "search", open: { search: text } }));
    return [...history, ...recent, ...searches];
  }

  private closePageMenu() {
    if (!this.pageMenu) return;
    this.pageMenu = null;
    this.render();
  }

  private toggleToolbarMenu() {
    if (this.pageMenu?.kind === "toolbar") {
      this.closePageMenu();
      return;
    }
    if (this.newTab && this.tabs.count === 0) this.closeNewTabModal();
    if (this.modalOpen()) return;
    this.pageMenu = { kind: "toolbar" };
    this.render();
  }

  private reopenNewTabIfEmpty() {
    if (this.tabs.count === 0 && !this.overlayOpen()) this.openNewTabModal();
  }

  private overlayOpen(): boolean {
    return this.modalOpen() || Boolean(this.pageMenu);
  }

  private openTabMenu(tabId: number, x: number, y: number) {
    if (this.modalOpen()) return;
    this.closeTabRename();
    this.pageMenu = { kind: "tab", tabId, x, y };
    this.render();
  }

  private openTabRename(tabId: number) {
    if (!this.tabs.has(tabId)) return;
    this.renamingTab = tabId;
    this.blurToOverlay();
    this.render();
  }

  private closeTabRename() {
    if (this.renamingTab == null) return;
    this.renamingTab = null;
    this.refocusPage();
    this.render();
  }

  private runTabMenu(tabId: number, id: string) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    switch (id) {
      case "tab.duplicate":
        this.tabs.duplicate(tabId);
        return;
      case "tab.copyLink":
        this.root?.setClipboard(tab.state.url);
        this.showToast("Link copied", "done");
        return;
      case "tab.rename":
        this.openTabRename(tabId);
        return;
      case "tab.close":
        void this.closeOrShutdown(tabId);
        return;
    }
  }

  private runPageMenu(id: string) {
    const menu = this.pageMenu;
    this.closePageMenu();
    if (menu?.kind === "tab") {
      this.runTabMenu(menu.tabId, id);
      return;
    }
    if (this.extensions?.runMenuItem(id, menu?.kind === "action" ? menu.extensionId : undefined)) return;
    if (id === "settings") return this.openSettings();
    if (id === "clear-data") return this.openClearData();
    if (id === "import") return this.openImport();
    const tab = this.tabs.active;
    const handle = tab?.ref.current;
    if (!menu || !tab || !handle) return;
    switch (id) {
      case "grab":
        void this.toggleGrab();
        return;
      case "record":
        if (this.activeRecord()) this.activeRecord()?.actions.complete();
        else void this.startRecording();
        return;
      case "inspect": {
        if (menu.kind !== "page") {
          this.openDevtools();
          return;
        }
        const { x: pageX, y: pageY } = menu.params;
        const contents = handle.webContents;
        if (tab.devtools) {
          contents.inspectElement(pageX, pageY);
          return;
        }
        contents.once("devtools-opened", () => contents.inspectElement(pageX, pageY));
        this.openDevtools();
        return;
      }
    }
    if (menu.kind !== "page") return;
    const { params } = menu;
    const contents = handle.webContents;
    switch (id) {
      case "page.back":
      case "page.forward":
      case "page.reload":
        this.runCommand(id);
        return;
      case "cut":
        contents.cut();
        this.root?.setClipboard(params.selectionText);
        return;
      case "copy":
        this.root?.setClipboard(params.selectionText);
        return;
      case "paste":
        contents.paste();
        return;
      case "select-all":
        contents.selectAll();
        return;
      case "search":
        this.tabs.create(this.searchUrl()(params.selectionText.trim()));
        return;
      case "copy-link":
        this.root?.setClipboard(params.linkURL);
        return;
      case "open-link-tab":
        this.tabs.create(params.linkURL);
        return;
      case "save-link":
        contents.downloadURL(params.linkURL);
        return;
      case "copy-image":
        void copyImage(contents, params).then(
          () => this.showToast("Image copied", "done"),
          (error) => this.showToast("Could not copy the image", "failed", error instanceof Error ? error.message : String(error)),
        );
        return;
      case "copy-media-address":
        this.root?.setClipboard(params.srcURL);
        return;
      case "open-media-tab":
        this.tabs.create(params.srcURL);
        return;
      case "save-media":
        contents.downloadURL(params.srcURL);
        return;
    }
  }

  private activeGrab(): Grab | null {
    const tab = this.tabs.active;
    return tab ? this.grabs.get(tab.id) ?? null : null;
  }

  private ensureCopyWatcher(): void {
    if (!this.copyOnSelect) return;
    const tab = this.tabs.active;
    const handle = tab?.ref.current;
    if (!tab || !handle || this.copyWatchers.has(tab.id)) return;
    const watcher = new CopyOnSelect(handle, {
      copied: (text) => {
        this.root?.setClipboard(text);
        this.showToast("Copied to clipboard", "done");
      },
    });
    this.copyWatchers.set(tab.id, watcher);
    void watcher.enable();
  }

  private grabFor(tab: Tab, handle: WebViewHandle): Grab {
    let grab = this.grabs.get(tab.id);
    if (!grab) {
      grab = new Grab(handle, {
        selected: (content, region) => void this.sendGrab(handle, content, region),
        changed: () => this.render(),
      });
      this.grabs.set(tab.id, grab);
    }
    return grab;
  }

  private async toggleGrab() {
    const tab = this.tabs.active;
    const handle = tab?.ref.current;
    if (!tab || !handle) return;
    const grab = this.grabFor(tab, handle);
    try {
      if (grab.active) await grab.deactivate();
      else {
        this.agentPanes.warm();
        await grab.activate();
      }
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : String(error), "failed");
    }
  }

  private async sendGrab(handle: WebViewHandle, content: string, region: GrabRegion | null) {
    const screenshot = region ? await grabScreenshot(handle, region, content, handle.state.url) : null;
    if (screenshot) await screenshot.copyWithText().catch(() => this.root?.setClipboard(content));
    else this.root?.setClipboard(content);
    try {
      const delivery = await this.agentPanes.send(content, screenshot);
      this.showToast(delivery ? "Sent to agent" : "Copied to clipboard", "done");
    } catch (error) {
      this.showToast(error instanceof Error ? error.message : String(error), "failed");
    }
  }

  private grabMenuItem(): PageMenuItem {
    return {
      id: "grab",
      label: this.activeGrab()?.active ? "Stop selection" : "Send to agent",
      enabled: true,
      shortcut: this.keymap.label("grab.toggle"),
    };
  }

  private toolMenuItems(): PageMenuItem[] {
    return [
      {
        id: "record",
        label: this.activeRecord() ? "Complete recording" : "Record",
        enabled: this.tabs.count > 0,
        shortcut: this.activeRecord() ? "" : this.keymap.label("record.toggle"),
      },
      {
        id: "inspect",
        label: "Inspect",
        enabled: this.tabs.count > 0,
        shortcut: this.keymap.label("devtools.toggle"),
      },
    ];
  }

  private toolbarMenuItems(): PageMenuItem[] {
    return [
      ...this.toolMenuItems(),
      {
        id: "clear-data",
        label: commandLabel("data.clear"),
        enabled: true,
        shortcut: this.keymap.label("data.clear"),
      },
      ...(IMPORT_SUPPORTED
        ? [{ id: "import", label: commandLabel("data.import"), enabled: true, shortcut: this.keymap.label("data.import") }]
        : []),
      ...(this.extensions
        ? [
            {
              id: "extensions",
              label: EXTENSIONS_LABEL,
              enabled: true,
              shortcut: "",
              children: this.extensions.toolbarMenuItems(),
            },
          ]
        : []),
      {
        id: "settings",
        label: commandLabel("settings.open"),
        enabled: true,
        shortcut: this.keymap.label("settings.open"),
      },
    ];
  }

  private tabMenuItems(): PageMenuItem[] {
    return [
      { id: "tab.duplicate", label: "Duplicate", enabled: true, shortcut: this.keymap.label("tab.duplicate") },
      { id: "tab.copyLink", label: "Copy link", enabled: true, shortcut: this.keymap.label("tab.copyLink") },
      { id: "tab.rename", label: "Rename tab", enabled: true, shortcut: this.keymap.label("tab.rename") },
      { id: "tab.close", label: "Close tab", enabled: true, shortcut: this.keymap.label("tab.close") },
    ];
  }

  private pageMenuKey(event: EngineKeyEvent): boolean {
    const menu = this.pageMenuView();
    if (!menu || !this.pageMenu) return false;
    const path = [...menu.cursor];
    const levels: PageMenuItem[][] = [menuItems(menu.groups)];
    for (const index of path.slice(0, -1)) levels.push(levels[levels.length - 1][index]?.children ?? []);
    const rows = levels[levels.length - 1];
    const selectable = (index: number) => !!rows[index] && !rows[index].separator && rows[index].enabled;
    const current = path.length > 0 ? rows[path[path.length - 1]] : undefined;
    const step = listStep(event);
    const enterChild = (item: PageMenuItem | undefined) => {
      const first = item?.children?.findIndex((child) => !child.separator && child.enabled) ?? -1;
      if (first < 0) return false;
      path.push(first);
      return true;
    };
    if (step) {
      if (path.length === 0) path.push(step > 0 ? -1 : rows.length);
      let at = path[path.length - 1];
      for (let tries = 0; tries < rows.length; tries++) {
        at = (at + step + rows.length) % rows.length;
        if (selectable(at)) break;
      }
      path[path.length - 1] = at;
    } else if (event.key === "right") {
      if (!enterChild(current)) return true;
    } else if (event.key === "left" || (event.key === "escape" && path.length > 1)) {
      if (path.length > 1) path.pop();
    } else if (event.key === "enter") {
      if (!current) return true;
      if (!enterChild(current)) {
        this.runPageMenu(current.id);
        return true;
      }
    } else {
      return false;
    }
    this.pageMenuKeys = { menu: this.pageMenu, path };
    this.render();
    return true;
  }

  private pageMenuView(): PageMenuView | null {
    const view = this.pageMenuContent();
    if (!view) return null;
    const cursor = this.pageMenuKeys.menu === this.pageMenu ? this.pageMenuKeys.path : [];
    return { ...view, cursor };
  }

  private pageMenuContent(): PageMenuView | null {
    if (!this.pageMenu || !this.layout) return null;
    if (this.pageMenu.kind === "toolbar") {
      return {
        x: this.layout.width,
        y: this.layout.toolbarHeight,
        zoom: {
          percent: Math.round((this.tabs.activeState?.zoom ?? 1) * 100),
          shortcut: zoomShortcut(this.keymap.label("zoom.out"), this.keymap.label("zoom.in")),
        },
        cursor: [],
        groups: [this.toolbarMenuItems()],
      };
    }
    if (this.pageMenu.kind === "tab") {
      return { x: this.pageMenu.x, y: this.pageMenu.y, cursor: [], groups: [this.tabMenuItems()] };
    }
    if (this.pageMenu.kind === "action") {
      return { x: this.pageMenu.x, y: this.pageMenu.y, cursor: [], groups: [this.pageMenu.items] };
    }
    const { params, canCopyImage, extensionItems } = this.pageMenu;
    const groups = pageMenuGroups(params, {
      searchEngine: this.searchEngineName(),
      canCopyImage: canCopyImage,
      canGoBack: this.tabs.activeState?.canGoBack ?? false,
      canGoForward: this.tabs.activeState?.canGoForward ?? false,
      shortcut: (id) => this.keymap.label(id),
    });
    return {
      x: this.pageMenu.x,
      y: this.pageMenu.y,
      cursor: [],
      groups: [...groups, extensionItems, [this.grabMenuItem(), ...this.toolMenuItems()]].filter((group) => group.length > 0),
    };
  }

  private keywordKey(event: EngineKeyEvent): boolean {
    const result = this.keyword.key(event, this.newTab ? "newForegroundTab" : "currentTab");
    if (!result) return false;
    if (result.done) {
      if (this.newTab) this.closeNewTabModal();
      else this.closeUrlEdit();
      return true;
    }
    if (this.newTab) this.newTab.query = result.text;
    else this.urlText = result.text;
    this.refreshAddressCapture();
    this.render();
    return true;
  }

  private refreshAddressCapture() {
    if (!this.newTab && !this.urlEditOpen) return;
    const base = this.newTab ? ["enter", "up", "down"] : ["escape"];
    this.setCaptureKeys([...new Set([...base, ...this.keyword.captureKeys()])]);
  }

  private openUrlEdit() {
    if (this.urlEditOpen) return;
    this.urlEditOpen = true;
    const url = this.tabs.activeState?.url ?? "";
    this.urlText = url === "about:blank" ? "" : url;
    this.enterOverlay([]);
    this.refreshAddressCapture();
    this.render();
  }

  private closeUrlEdit() {
    if (!this.urlEditOpen) return;
    this.urlEditOpen = false;
    this.keyword.cancel();
    this.leaveOverlay();
    this.render();
  }

  private shownUrl(tab: Tab): string {
    const replaced = this.extensions?.addressOf(tab) ?? null;
    return addressBarUrl(tab.state.url, replaced);
  }

  private shownState(): WebViewState {
    const tab = this.tabs.active;
    if (!tab) return this.fallbackState;
    const url = this.shownUrl(tab);
    return url === tab.state.url ? tab.state : { ...tab.state, url };
  }

  private openNewTabModal() {
    if (this.newTab) return;
    const override = this.extensions?.extensions.newTabUrl() ?? null;
    if (override) {
      this.tabs.create(override);
      return;
    }
    this.newTab = {
      query: "",
      earlyKeys: 0,
      history: null,
      recent: [],
      suggestions: [],
      index: -1,
      seq: 0,
      timer: null,
      openedWithoutTabs: this.tabs.count === 0,
      browsing: null,
    };
    this.blurToOverlay();
    this.setCaptureKeys(["enter", "up", "down"]);
    this.render();
  }

  private pickNewTab(index: number) {
    const session = this.newTab;
    if (!session) return;
    const item = session.browsing ? this.browseRows(session.browsing.filter)[index] : this.newTabResults(session)[index];
    if (!item) return;
    if (item.open === "browse") return this.browseHistory(false);
    if ("search" in item.open) return this.actions.newTabSubmit(item.open.search);
    this.tabs.create(item.open.url);
    this.closeNewTabModal();
  }

  private browseHistory(direct: boolean) {
    const session = this.newTab;
    if (!session) return;
    session.browsing = { filter: "", index: 0, direct };
    this.render();
  }

  private stopBrowsingHistory() {
    const session = this.newTab;
    if (!session) return;
    if (session.browsing?.direct) return this.dismissNewTabModal();
    session.browsing = null;
    this.newTabQuery(session.query);
  }

  private lastVisited(): NewTabItem[] {
    if (!this.recentUrlsOn()) return [];
    return this.recentUrls
      .newestFirst()
      .slice(0, NEWEST_LIMIT)
      .map((entry) => withSavedFavicon(visitedItem(entry)));
  }

  private browseRows(filter: string): NewTabItem[] {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return this.recentUrls
      .newestFirst()
      .map((entry) => ({ entry, shown: displayUrl(entry.url) }))
      .filter(({ entry, shown }) => words.every((word) => `${entry.title} ${shown}`.toLowerCase().includes(word)))
      .slice(0, BROWSE_LIMIT)
      .map(({ entry }) => visitedItem(entry));
  }

  private newTabView(session: NewTabState): NewTabView {
    const base = { noTabs: this.tabs.count === 0, earlyKeys: session.earlyKeys };
    const browsing = session.browsing;
    if (!browsing) {
      return { ...base, results: this.newTabResults(session), index: session.index, browsing: false, query: session.query, empty: null };
    }
    const rows = this.browseRows(browsing.filter);
    const empty = rows.length > 0 ? null : this.recentUrls.size > 0 ? TAB_HISTORY_COPY.none : TAB_HISTORY_COPY.empty;
    return {
      ...base,
      results: rows.map(withSavedFavicon),
      index: browsing.index,
      browsing: true,
      query: browsing.filter,
      empty,
    };
  }

  private closeNewTabModal() {
    if (!this.newTab) return;
    this.keyword.cancel();
    if (this.newTab.timer) clearTimeout(this.newTab.timer);
    this.newTab = null;
    this.setCaptureKeys(this.pageKeyCapture());
    this.refocusPage();
    this.render();
  }

  private dismissNewTabModal() {
    if (this.tabs.count > 0) this.closeNewTabModal();
  }

  private typeBeforeNewTabInput(event: EngineKeyEvent) {
    const session = this.newTab;
    const erase = event.key === "backspace";
    if (!session || (!erase && !event.text) || event.mods.ctrl || event.mods.alt || event.mods.super) return;
    const typed = session.browsing?.filter ?? session.query;
    session.earlyKeys++;
    this.newTabQuery(erase ? [...typed].slice(0, -1).join("") : typed + event.text);
  }

  private newTabQuery(text: string) {
    const session = this.newTab;
    if (!session) return;
    if (session.browsing) {
      session.browsing = { ...session.browsing, filter: text, index: 0 };
      this.render();
      return;
    }
    session.query = this.keyword.type(text);
    session.index = -1;
    this.refreshAddressCapture();
    if (this.keyword.active) {
      if (session.timer) clearTimeout(session.timer);
      session.timer = null;
      session.seq++;
      session.suggestions = [];
      this.render();
      return;
    }
    session.history = this.recentUrlsOn() ? historyMatch(text) : null;
    session.recent = this.recentUrlsOn() ? this.recentUrls.match(text) : [];
    session.index = session.history === "exact" ? 0 : session.recent[0]?.confident ? (session.history ? 1 : 0) : -1;
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    if (!text.trim() || this.settings.get("search.suggestions") === SUGGESTIONS_OFF) {
      session.seq++;
      session.suggestions = [];
      this.render();
      return;
    }
    session.timer = setTimeout(() => this.requestSuggestions(text), 120);
    this.render();
  }

  private requestSuggestions(query: string) {
    const session = this.newTab;
    if (!session) return;
    const seq = ++session.seq;
    fetchSuggestions(this.settings.get("search.suggestions"), query)
      .then((suggestions) => {
        if (this.newTab !== session || session.seq !== seq) return;
        session.suggestions = suggestions;
        if (session.index >= this.newTabResults(session).length) session.index = -1;
        this.render();
      })
      .catch(() => { });
  }

  private openFind() {
    if (this.findOpen) return;
    this.findOpen = true;
    this.blurToOverlay();
    this.setCaptureKeys(["enter"]);
    this.render();
  }

  private closeFind() {
    if (!this.findOpen) return;
    this.findOpen = false;
    this.tabs.activeHandle?.stopFind();
    this.setCaptureKeys(this.pageKeyCapture());
    this.refocusPage();
    this.render();
  }

  private openPalette() {
    if (this.palette) return;
    this.palette = { query: "", index: 0 };
    this.enterOverlay(["enter", "up", "down"]);
    this.render();
  }

  private closePalette() {
    if (!this.palette) return;
    this.palette = null;
    this.leaveOverlay();
    this.render();
  }

  private runPalette(index?: number) {
    const items = this.filteredPalette();
    const chosen = items[index ?? this.palette?.index ?? 0];
    this.closePalette();
    chosen?.run();
  }

  private paletteActions(): PaletteAction[] {
    const devtoolsOpen = this.tabs.active?.devtools ?? false;
    const command = (id: CommandId): PaletteAction => ({
      id,
      label: this.paletteLabel(id),
      shortcut: this.paletteShortcut(id),
      run: () => this.runCommand(id),
    });
    return [
      command("find"),
      command("tab.next"),
      command("tab.previous"),
      command("record.toggle"),
      command("grab.toggle"),
      command("devtools.toggle"),
      command("toolbar.toggle"),
      command("tab.duplicate"),
      command("tab.copyLink"),
      command("tab.rename"),
      ...(this.recentUrlsOn() ? [command("history.open")] : []),
      command("data.clear"),
      ...(IMPORT_SUPPORTED ? [command("data.import")] : []),
      ...(DEV_BUILD || this.settings.get("debug.developerMode") === "on"
        ? [
          {
            id: "profile",
            label: this.profiling ? "Stop profile" : "Start profile",
            shortcut: "",
            run: () => void this.toggleProfile(),
          },
          {
            id: "highlight-transmits",
            label: this.root?.highlightTransmits()
              ? "Hide transmit outlines"
              : "Show transmit outlines",
            shortcut: "",
            run: () =>
              this.settings.actions.set(
                "render.transmitOutlines",
                this.root?.highlightTransmits() ? "off" : "on",
              ),
          },
        ]
        : []),
      ...(devtoolsOpen
        ? [
            {
              id: "devtools-dock",
              label:
                this.devtoolsDockSide === "bottom"
                  ? "Dock devtools right"
                  : "Dock devtools bottom",
              shortcut: "",
              run: () =>
                this.setDevtoolsDockSide(this.devtoolsDockSide === "bottom" ? "right" : "bottom"),
            },
          ]
        : []),
      ...(this.view.env.TERMINAL_BROWSER_DEV_SOCKET
        ? [
          {
            id: "dev-reload",
            label: "Reload instance",
            shortcut: "ctrl+shift+e",
            run: () => this.requestDevReload(this.view.env.TERMINAL_BROWSER_DEV_SOCKET!),
          },
        ]
        : []),
      ...(this.extensions
        ? [{ id: "extensions", label: EXTENSIONS_LABEL, shortcut: "", run: () => this.extensions?.openManager() }]
        : []),
      command("settings.open"),
    ];
  }

  private activateAdjacentTab(step: 1 | -1) {
    const tabs = this.tabs.all();
    const active = this.tabs.active;
    if (!active || tabs.length < 2) return;
    const at = tabs.findIndex((tab) => tab.id === active.id);
    this.tabs.activate(tabs[(at + step + tabs.length) % tabs.length]!.id);
  }

  private requestDevReload(socketPath: string) {
    const connection = net.connect(socketPath, () => connection.end("reload\n"));
    connection.on("error", () => {});
  }

  private paletteLabel(id: CommandId): string {
    switch (id) {
      case "record.toggle": {
        const record = this.activeRecord();
        if (!record) return "Record page";
        return record.reviewing ? "Complete recording" : "Stop recording";
      }
      case "grab.toggle":
        return this.activeGrab()?.active ? "Stop selection" : "Send to agent";
      case "devtools.toggle":
        return this.tabs.active?.devtools ? "Close devtools" : "Open devtools";
      case "toolbar.toggle":
        return this.toolbarShown ? "Hide toolbar" : "Show toolbar";
      default:
        return commandLabel(id);
    }
  }

  private paletteShortcut(id: CommandId): string {
    if (id === "record.toggle" && this.activeRecord()?.reviewing) return "ctrl+enter";
    return this.keymap.label(id);
  }

  private filteredPalette(): PaletteAction[] {
    if (!this.palette) return [];
    const query = this.palette.query.toLowerCase();
    return this.paletteActions().filter((action) => action.label.toLowerCase().includes(query));
  }

  private recalculateLayout() {
    if (!this.root) return;
    const reviewing = this.activeRecord()?.reviewing ?? false;
    const result = this.layoutWith(this.root, this.tabs.active?.devtools ?? false, reviewing);
    this.layout = result.chrome;
    this.surfaceLayout = result.surface;
    this.tabRects = {
      plain: this.layoutWith(this.root, false, false).chrome.page,
      docked: this.layoutWith(this.root, true, false).chrome.page,
    };
  }

  private layoutWith(root: Root, devtools: boolean, reviewing: boolean): SessionLayout {
    const info = { ...root.info, basePx: root.info.basePx * this.uiZoom };
    return computeLayout(
      info,
      root.displayScale,
      devtools && !reviewing ? { dock: this.devtoolsDockSide, fraction: this.devtoolsFraction } : null,
      reviewing ? recordBarHeight(info) : 0,
      {
        bare: this.view.env.TERMINAL_BROWSER_NO_CHROME === "1",
        padded: this.settings.get("window.padding") === "on",
        bordered: this.settings.get("window.border") === "on",
        rounded: this.settings.get("window.rounded") === "on",
        toolbar: reviewing || this.toolbarShown,
        tabRow: !reviewing && this.tabs.count > 1,
      },
      this.extensions?.sidePanel && !reviewing ? this.sidePanelCssWidth * root.displayScale : null,
    );
  }

  private resolveInput(text: string): string {
    return this.resolveUrl(searchOrUrl(text, this.ctx.cwd, this.searchUrl()));
  }

  pageContext(): PageContext {
    const colors = this.root?.info.colors;
    return { cwd: this.ctx.cwd, theme: colors ? makeTheme(colors) : null };
  }

  showsStartPage(): boolean {
    return (this.tabs.activeState?.url ?? "").startsWith(START_URL);
  }

  private initialUrl(): string | null {
    const arg = this.argv.find((argument) => !argument.startsWith("-"));
    return arg ? normalizeUrl(arg, this.ctx.cwd, this.searchUrl()) : null;
  }
}

interface PaletteAction {
  id: string;
  label: string;
  shortcut: string;
  run(): void;
}

function terminalOf(env: NodeJS.ProcessEnv): Terminal | null {
  const socket = terminalSocket(env);
  return socket ? socketTerminal(socket) : detect(env);
}

function displayScaleAtCursor(): number {
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).scaleFactor;
}

function splitDirection(value: string | null): InstanceRow["splitDir"] {
  const directions = ["right", "left", "down", "up"] as const;
  return directions.find((direction) => direction === value) ?? null;
}

function flagValue(argv: string[], flag: string): string | null {
  return (
    argv.find((argument) => argument.startsWith(`${flag}=`))?.slice(flag.length + 1) ?? null
  );
}

function embeddedAgent(url: string | undefined, token: string | undefined): EmbeddedAgent | null {
  if (!url) return null;
  return {
    async send(content, screenshot) {
      const response = await fetch(`${url.replace(/\/$/, "")}/agent-text`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ text: content, screenshot }),
      });
      return response.ok;
    },
  };
}
