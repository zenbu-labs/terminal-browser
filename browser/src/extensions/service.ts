import fs from "node:fs";
import path from "node:path";

import { app, session as electronSession } from "electron";
import type { Session, WebContents } from "electron";
import type { WebViewState } from "@zenbu-labs/pixel";

import {
  deleteExtension,
  extensionErrorCollection,
  extensionsDeveloperMode,
  extensionUserScriptsAllowed,
  getExtension,
  listExtensions,
  readManifestFile,
  saveExtension,
  updateExtension,
} from "shared";
import type { ExtensionRecord } from "shared";

import { canonicalUrl } from "../canonical-url";
import { tabHandle } from "../session/tabs";
import type { Tab, TabObserver } from "../session/tabs";
import { ActionStore } from "./action";
import { OmniboxStore } from "./api/omnibox";
import { CommandStore } from "./commands";
import { EventHub } from "./events";
import type { EventFilterMatch } from "./events";
import { Importer } from "./import";
import { Installer } from "./install";
import { ExtensionManager } from "./manage";
import { LoadedExtension, allowsFileAccess } from "./loaded";
import { MenuStore } from "./menus";
import { listenForUserActivation } from "./user-activation";
import { asManifest } from "./manifest";
import { Router } from "./router";
import { SenderTabs } from "./sender-tabs";
import { SidePanelStore } from "./side-panel";
import { PopupWindowStore } from "./popup-windows";
import { TabStates } from "./tab-state";
import type { Caller } from "./router";
import type { ExtensionWindow, TabRef, WindowHost } from "./window";

export type SurfaceKind = "action-popup" | "side-panel";

interface Surface {
  window: ExtensionWindow;
  kind: SurfaceKind;
  extensionId: string;
}

type ServiceListener = () => void;

export const WINDOW_ID_NONE = -1;
export const WINDOW_ID_CURRENT = -2;

let instance: ExtensionService | null = null;

function preloadPath(name: string): string {
  const candidates = [path.join(__dirname, name), path.join(__dirname, "..", name)];
  const found = candidates.find((file) => fs.existsSync(file));
  // fixme: placeholder copy
  if (!found) throw new Error(`${name} missing (looked in ${candidates.join(", ")})`);
  return found;
}

export function extensionService(): ExtensionService {
  // fixme: placeholder copy
  if (!instance) throw new Error("extension service has not started");
  return instance;
}

export function startExtensionService(target: Session = electronSession.defaultSession): ExtensionService {
  instance ??= new ExtensionService(target);
  return instance;
}

// Owns every loaded extension and the panes they see as windows. Feature
// stores (actions, and later menus, side panels...) hang off it and listen
// for loads, unloads and tab changes through its on* hooks.
export class ExtensionService {
  readonly router: Router;
  readonly events: EventHub;
  readonly actions: ActionStore;
  readonly manager: ExtensionManager;
  readonly installer: Installer;
  readonly importer: Importer;
  readonly senderTabs: SenderTabs;
  readonly menus: MenuStore;
  readonly commands: CommandStore;
  readonly omnibox: OmniboxStore;
  readonly sidePanels: SidePanelStore;
  readonly popupWindows: PopupWindowStore;
  readonly loaded = new Map<string, LoadedExtension>();
  readonly errors = new Map<string, string[]>();
  readonly loadErrors = new Map<string, string>();
  readonly tabStates = new TabStates();
  // Pages like chrome://newtab that an extension replaced keep reporting Chrome's URL.
  private readonly overriddenPages = new Map<number, { chromeUrl: string; url: string }>();
  private readonly windows = new Map<number, ExtensionWindow>();
  private readonly surfaces = new Map<number, Surface>();
  private readonly listeners = new Set<ServiceListener>();
  private nextWindowId = 1;
  private lastFocusedWindowId: number | null = null;
  private focusedWindowId: number | null = null;
  private readonly ready: Promise<void>;
  private activated = false;
  private readonly activateListeners: (() => void)[] = [];
  private readonly loadListeners = new Set<(extension: LoadedExtension) => void>();
  private readonly unloadListeners = new Set<(id: string) => void>();
  private readonly uninstallListeners = new Set<(id: string) => void>();
  private readonly contentsListeners = new Set<(contents: WebContents, ref: TabRef) => void>();
  private readonly readyContents = new Map<WebContents, TabRef>();
  private readonly tabEvents = new Map<number, TabEvents>();
  private readonly expectedPanes = new Map<string, (window: ExtensionWindow) => void>();
  private readonly panesFromExtensions = new Set<number>();

  constructor(readonly session: Session) {
    this.router = new Router(session, (id) => this.loaded.get(id) ?? null);
    this.events = new EventHub(session, this.router, (id) => this.loaded.has(id));
    this.actions = new ActionStore(this);
    this.manager = new ExtensionManager(this);
    this.installer = new Installer(this);
    this.importer = new Importer(this);
    this.senderTabs = new SenderTabs(this);
    this.menus = new MenuStore(this);
    this.commands = new CommandStore(this);
    this.omnibox = new OmniboxStore(this);
    this.sidePanels = new SidePanelStore(this);
    this.popupWindows = new PopupWindowStore(this);
    session.registerPreloadScript({ type: "frame", filePath: preloadPath("chrome-web-store-preload.js") });
    listenForUserActivation();
    this.ready = this.loadAll();
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  // Nothing extension-specific runs in pages or listens for IPC until the first
  // extension is installed, so people without extensions don't pay for it.
  onActivate(listener: () => void) {
    if (this.activated) listener();
    else this.activateListeners.push(listener);
  }

  activate() {
    if (this.activated) return;
    this.activated = true;
    const preload = preloadPath("extension-preload.js");
    this.session.registerPreloadScript({ type: "frame", filePath: preload });
    this.session.registerPreloadScript({ type: "service-worker", filePath: preload });
    this.router.listen();
    this.events.listen();
    for (const events of this.tabEvents.values()) events.trackOpenTabs();
    for (const listener of this.activateListeners.splice(0)) listener();
  }

  get active(): boolean {
    return this.activated;
  }

  onChange(listener: ServiceListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onLoad(listener: (extension: LoadedExtension) => void): () => void {
    this.loadListeners.add(listener);
    return () => this.loadListeners.delete(listener);
  }

  onUnload(listener: (id: string) => void): () => void {
    this.unloadListeners.add(listener);
    return () => this.unloadListeners.delete(listener);
  }

  // Runs once an extension's install record is gone, after it was unloaded.
  onUninstall(listener: (id: string) => void): () => void {
    this.uninstallListeners.add(listener);
    return () => this.uninstallListeners.delete(listener);
  }

  uninstalled(id: string) {
    for (const listener of [...this.uninstallListeners]) {
      try {
        listener(id);
      } catch (error) {
        console.error(error);
      }
    }
  }

  // Runs for every tab's web contents once the tab is ready, and right away for tabs that already are.
  onTabContents(listener: (contents: WebContents, ref: TabRef) => void): () => void {
    this.contentsListeners.add(listener);
    for (const [contents, ref] of [...this.readyContents]) {
      try {
        listener(contents, ref);
      } catch (error) {
        console.error(error);
      }
    }
    return () => this.contentsListeners.delete(listener);
  }

  tabContentsReady(contents: WebContents, ref: TabRef) {
    this.readyContents.set(contents, ref);
    contents.once("destroyed", () => this.readyContents.delete(contents));
    for (const listener of [...this.contentsListeners]) {
      try {
        listener(contents, ref);
      } catch (error) {
        console.error(error);
      }
    }
  }

  changed() {
    for (const listener of [...this.listeners]) listener();
    for (const window of this.windows.values()) window.host.extensionsChanged();
  }

  private async loadAll() {
    await app.whenReady();
    const records = listExtensions();
    if (records.length > 0) this.activate();
    for (const record of records) {
      if (!record.enabled) continue;
      const extension = await this.load(record).catch(() => null);
      if (extension) this.events.dispatch(extension.id, "runtime.onStartup", []);
    }
    this.changed();
  }

  async load(record: ExtensionRecord): Promise<LoadedExtension> {
    this.activate();
    if (this.loaded.has(record.id)) await this.unload(record.id);
    let electronExtension: Electron.Extension;
    try {
      readManifestFile(record.path);
      electronExtension = await this.session.extensions.loadExtension(record.path, { allowFileAccess: allowsFileAccess(record) });
    } catch (error) {
      this.loadErrors.set(record.id, error instanceof Error ? error.message : String(error));
      this.changed();
      throw error;
    }
    if (electronExtension.id !== record.id) {
      deleteExtension(record.id);
      record = { ...record, id: electronExtension.id };
      saveExtension(record);
    }
    if (record.name !== electronExtension.name || record.version !== electronExtension.version) {
      record = updateExtension(record.id, { name: electronExtension.name, version: electronExtension.version }) ?? record;
    }
    this.session.extensions.setUserScriptsAllowed(record.id, extensionUserScriptsAllowed(record.id));
    const extension = new LoadedExtension(record, asManifest(electronExtension.manifest));
    this.loaded.set(extension.id, extension);
    this.loadErrors.delete(extension.id);
    this.events.extensionLoaded(extension.id);
    this.actions.extensionLoaded(extension);
    for (const listener of [...this.loadListeners]) listener(extension);
    this.changed();
    return extension;
  }

  // Like Chrome's error console: only in Developer mode, and then for unpacked
  // extensions unless turned off, for the rest only once turned on.
  collectsErrors(id: string): boolean {
    if (!extensionsDeveloperMode()) return false;
    return extensionErrorCollection(id) ?? getExtension(id)?.source === "unpacked";
  }

  // Failing to load is shown to everyone, what an extension logged only in Developer mode.
  visibleErrors(id: string): string[] {
    const failed = this.loadErrors.get(id);
    const logged = extensionsDeveloperMode() ? (this.errors.get(id) ?? []) : [];
    return failed === undefined ? logged : [failed, ...logged];
  }

  clearErrors(id: string) {
    this.errors.delete(id);
    this.loadErrors.delete(id);
    this.changed();
  }

  async unload(id: string) {
    const extension = this.loaded.get(id);
    if (!extension) return;
    this.loaded.delete(id);
    for (const listener of [...this.unloadListeners]) listener(id);
    this.events.extensionUnloaded(id);
    this.actions.extensionUnloaded(id);
    for (const window of this.windows.values()) window.host.closeActionPopup(id);
    for (const { window, tab } of this.allTabs()) {
      if (tab.state.url.startsWith(extension.baseUrl)) window.host.closeTab(tab.id);
    }
    try {
      this.session.extensions.removeExtension(id);
    } catch {}
    this.changed();
  }

  // Brings what is loaded in line with the extension records, after the CLI changed them without a running browser.
  async reconcile() {
    const records = listExtensions();
    const wanted = new Map(records.filter((record) => record.enabled).map((record) => [record.id, record]));
    for (const id of [...this.loaded.keys()]) {
      if (wanted.has(id)) continue;
      await this.unload(id);
      if (!records.some((record) => record.id === id)) this.uninstalled(id);
    }
    for (const record of wanted.values()) {
      const current = this.loaded.get(record.id);
      if (!current || current.record.version !== record.version || current.path !== record.path) {
        await this.load(record).catch(() => {});
      } else {
        current.record = record;
        current.refreshPermissions();
      }
    }
    this.changed();
  }

  get(id: string): LoadedExtension | null {
    return this.loaded.get(id) ?? null;
  }

  record(id: string): ExtensionRecord | null {
    return getExtension(id);
  }

  addWindow(host: WindowHost, token: string | null = null): ExtensionWindow {
    const window: ExtensionWindow = { id: this.nextWindowId++, host };
    this.windows.set(window.id, window);
    const expected = token ? this.expectedPanes.get(token) : undefined;
    if (expected && token) {
      this.expectedPanes.delete(token);
      this.panesFromExtensions.add(window.id);
    }
    if (this.lastFocusedWindowId === null || host.focused()) this.lastFocusedWindowId = window.id;
    if (host.focused()) this.focusedWindowId = window.id;
    const events = new TabEvents(this, window);
    this.tabEvents.set(window.id, events);
    host.tabs.observer = events;
    this.broadcastWindow("windows.onCreated", window);
    expected?.(window);
    return window;
  }

  // windows.create opens a pane, whose browser then joins as a new window carrying `token`.
  expectPane(token: string, timeoutMs: number): Promise<ExtensionWindow | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.expectedPanes.delete(token);
        resolve(null);
      }, timeoutMs);
      this.expectedPanes.set(token, (window) => {
        clearTimeout(timer);
        resolve(window);
      });
    });
  }

  forgetPane(token: string) {
    this.expectedPanes.delete(token);
  }

  openedByExtension(window: ExtensionWindow): boolean {
    return this.panesFromExtensions.has(window.id);
  }

  reservePopupWindowId(): number {
    return this.nextWindowId++;
  }

  removeWindow(window: ExtensionWindow) {
    if (!this.windows.has(window.id)) return;
    const events = this.tabEvents.get(window.id);
    for (const tab of [...window.host.tabs.all()]) events?.removed(tab, true);
    window.host.tabs.observer = null;
    this.windows.delete(window.id);
    this.tabEvents.delete(window.id);
    this.panesFromExtensions.delete(window.id);
    this.sidePanels.windowRemoved(window);
    this.popupWindows.windowRemoved(window);
    if (this.focusedWindowId === window.id) this.focusedWindowId = null;
    for (const [contentsId, surface] of [...this.surfaces]) {
      if (surface.window === window) this.surfaces.delete(contentsId);
    }
    if (this.lastFocusedWindowId === window.id) this.lastFocusedWindowId = [...this.windows.keys()].pop() ?? null;
    this.broadcast("windows.onRemoved", () => [window.id]);
  }

  windowFocused(window: ExtensionWindow, focused: boolean) {
    if (!focused) {
      if (this.focusedWindowId !== window.id) return;
      this.focusedWindowId = null;
      this.broadcast("windows.onFocusChanged", () => [WINDOW_ID_NONE]);
      return;
    }
    if (this.focusedWindowId === window.id) return;
    this.focusedWindowId = window.id;
    this.lastFocusedWindowId = window.id;
    this.broadcast("windows.onFocusChanged", () => [this.popupWindows.focusedIn(window) ?? window.id]);
  }

  popupWindowFocused(window: ExtensionWindow, popupId: number | null) {
    if (!this.popupWindows.setFocused(window, popupId)) return;
    if (this.lastFocusedWindowId === window.id && window.host.focused()) {
      this.broadcast("windows.onFocusChanged", () => [popupId ?? window.id]);
    }
  }

  isLastFocused(window: ExtensionWindow): boolean {
    return this.lastFocusedWindowId === window.id;
  }

  windowBoundsChanged(window: ExtensionWindow) {
    this.broadcastWindow("windows.onBoundsChanged", window);
  }

  allWindows(): ExtensionWindow[] {
    return [...this.windows.values()];
  }

  window(id: number): ExtensionWindow | null {
    return this.windows.get(id) ?? null;
  }

  lastFocusedWindow(): ExtensionWindow | null {
    return (this.lastFocusedWindowId !== null && this.windows.get(this.lastFocusedWindowId)) || this.allWindows()[0] || null;
  }

  currentWindow(caller: Caller): ExtensionWindow | null {
    if (caller.kind === "frame") {
      const own = this.windowForContents(caller.contents.id);
      if (own) return own;
    }
    return this.lastFocusedWindow();
  }

  resolveWindowId(caller: Caller, windowId: unknown): ExtensionWindow | null {
    if (windowId === undefined || windowId === null || windowId === WINDOW_ID_CURRENT) return this.currentWindow(caller);
    if (typeof windowId !== "number") return null;
    return this.windows.get(windowId) ?? null;
  }

  windowForContents(contentsId: number): ExtensionWindow | null {
    const tab = this.tabRef(contentsId);
    if (tab) return tab.window;
    return this.surfaces.get(contentsId)?.window ?? this.popupWindows.forContents(contentsId)?.owner ?? null;
  }

  // Pages the browser draws for an extension outside its tabs, like the action popup.
  registerSurface(contents: WebContents, window: ExtensionWindow, kind: SurfaceKind, extensionId: string) {
    this.surfaces.set(contents.id, { window, kind, extensionId });
    contents.once("destroyed", () => {
      if (this.surfaces.get(contents.id)?.window === window) this.surfaces.delete(contents.id);
    });
  }

  surface(contentsId: number): Surface | null {
    return this.surfaces.get(contentsId) ?? null;
  }

  tabRef(contentsId: number): TabRef | null {
    for (const window of this.windows.values()) {
      const tab = window.host.tabs.byContentsId(contentsId);
      if (tab) return { window, tab };
    }
    return null;
  }

  allTabs(): TabRef[] {
    return this.allWindows().flatMap((window) =>
      window.host.tabs
        .all()
        .filter((tab) => tab.contentsId !== null)
        .map((tab) => ({ window, tab })),
    );
  }

  contentsOf(tab: Tab): WebContents | null {
    try {
      const contents = tabHandle(tab)?.webContents ?? null;
      return contents && !contents.isDestroyed() ? contents : null;
    } catch {
      return null;
    }
  }

  broadcast(event: string, argsFor: (extension: LoadedExtension) => unknown[] | null, match?: EventFilterMatch) {
    if (event.startsWith("tabs.") || event.startsWith("windows.")) this.senderTabs.changed();
    for (const extension of this.loaded.values()) {
      if (!this.events.hasListener(extension.id, event)) continue;
      const args = argsFor(extension);
      if (args) this.events.dispatch(extension.id, event, args, match);
    }
  }

  dispatch(extensionId: string, event: string, args: unknown[], match?: EventFilterMatch) {
    this.events.dispatch(extensionId, event, args, match);
  }

  private broadcastWindow(event: string, window: ExtensionWindow) {
    this.broadcast(event, () => [this.windowInfo(window, false)]);
  }

  windowInfo(window: ExtensionWindow, populate: boolean, extension?: LoadedExtension): chrome.windows.Window {
    const { width, height } = window.host.size();
    const info: chrome.windows.Window = {
      id: window.id,
      focused: window.id === this.lastFocusedWindowId && window.host.focused() && this.popupWindows.focusedIn(window) === undefined,
      top: 0,
      left: 0,
      width,
      height,
      incognito: false,
      type: "normal",
      state: "normal",
      alwaysOnTop: false,
    };
    if (populate && extension) {
      info.tabs = window.host.tabs
        .all()
        .filter((tab) => tab.contentsId !== null)
        .map((tab) => this.tabInfo(extension, { window, tab }));
    }
    return info;
  }

  tabInfo(extension: LoadedExtension, { window, tab }: TabRef): chrome.tabs.Tab {
    const tabs = window.host.tabs;
    const active = tabs.active === tab;
    const contents = this.contentsOf(tab);
    const extras = tab.contentsId !== null ? this.tabStates.peek(tab.contentsId) : null;
    const committed = extras && !extras.committed ? "" : tab.state.url;
    const pending = extras?.pendingUrl;
    const url = this.replacedPage(tab.contentsId, committed) ?? committed;
    const pendingUrl = pending && pending !== committed ? (this.replacedPage(tab.contentsId, pending) ?? pending) : undefined;
    const info: chrome.tabs.Tab = {
      id: tab.contentsId ?? -1,
      index: tabs.all().indexOf(tab),
      windowId: window.id,
      active,
      highlighted: active,
      selected: active,
      pinned: false,
      audible: tab.state.audible,
      discarded: extras?.discarded ?? false,
      autoDiscardable: true,
      frozen: false,
      groupId: -1,
      ...NOT_SPLIT,
      incognito: false,
      mutedInfo: { muted: tab.state.muted },
      status: extras?.discarded ? "unloaded" : tab.state.loading ? "loading" : "complete",
      width: contents ? window.host.size().width : 0,
      height: contents ? window.host.size().height : 0,
      lastAccessed: tab.lastAccessed,
      url,
      title: tab.state.title || url || pendingUrl || "",
    };
    if (pendingUrl) info.pendingUrl = pendingUrl;
    if (extras?.favIconUrl) info.favIconUrl = extras.favIconUrl;
    const opener = tab.openerId !== null ? tabs.get(tab.openerId) : null;
    if (opener?.contentsId) info.openerTabId = opener.contentsId;
    return this.scrubTab(extension, info);
  }

  forgetOverride(contentsId: number) {
    this.overriddenPages.delete(contentsId);
  }

  overridePage(contentsId: number, chromeUrl: string, url: string) {
    this.overriddenPages.set(contentsId, { chromeUrl, url });
  }

  // The Chrome page, like chrome://newtab/, that an extension's page at `url` stands in for in this tab.
  replacedPage(contentsId: number | null, url: string): string | null {
    const overridden = contentsId !== null ? this.overriddenPages.get(contentsId) : undefined;
    return overridden?.url === url ? overridden.chromeUrl : null;
  }

  reloadDiscarded({ tab }: TabRef) {
    const extras = tab.contentsId !== null ? this.tabStates.peek(tab.contentsId) : null;
    if (!extras?.discarded) return;
    extras.discarded = false;
    this.contentsOf(tab)?.reload();
  }

  whenCommitted(tab: Tab): Promise<void> {
    const contents = this.contentsOf(tab);
    if (!contents || tab.contentsId === null || this.tabStates.peek(tab.contentsId)?.committed) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        contents.off("did-navigate", done);
        contents.off("did-stop-loading", done);
        contents.off("destroyed", done);
        resolve();
      };
      contents.on("did-navigate", done);
      contents.on("did-stop-loading", done);
      contents.once("destroyed", done);
    });
  }

  tabChanged({ window, tab }: TabRef, change: chrome.tabs.OnUpdatedInfo) {
    this.tabEvents.get(window.id)?.announce(tab, change);
  }

  // Chrome's ExtensionTabUtil::ScrubTabForExtension: without the tabs permission or access to the page's host,
  // an extension doesn't see a tab's URL, title or favicon.
  scrubTab(extension: LoadedExtension, info: chrome.tabs.Tab): chrome.tabs.Tab {
    let scrubbed = info;
    if (!extension.canSeeTab(info.url ?? "")) {
      const { url: _url, title: _title, favIconUrl: _favicon, ...rest } = scrubbed;
      scrubbed = rest as chrome.tabs.Tab;
    }
    if (scrubbed.pendingUrl !== undefined && !extension.canSeeTab(scrubbed.pendingUrl)) {
      const { pendingUrl: _pending, ...rest } = scrubbed;
      scrubbed = rest as chrome.tabs.Tab;
    }
    return scrubbed;
  }
}

const ERR_ABORTED = -3;

// Chrome's tabs also say which split view they're in (missing from @types/chrome); terminal-browser has none.
const NOT_SPLIT: object = { splitViewId: -1 };

// The part of a tab change an extension may see: only what its scrubbed view of the tab shows.
export function visibleTabChange(change: chrome.tabs.OnUpdatedInfo, scrubbed: chrome.tabs.Tab): chrome.tabs.OnUpdatedInfo | null {
  const visible = { ...change };
  if (visible.url !== undefined && visible.url !== scrubbed.url && visible.url !== scrubbed.pendingUrl) delete visible.url;
  if (scrubbed.url === undefined) {
    delete visible.url;
    delete visible.title;
    delete visible.favIconUrl;
  }
  return Object.keys(visible).length > 0 ? visible : null;
}

// WebContents.getURL() already shows a navigation that hasn't committed yet; the frame doesn't.
function committedUrl(contents: WebContents): string {
  try {
    return contents.mainFrame.url;
  } catch {
    return "";
  }
}

// Turns tab changes in one pane into chrome.tabs events for every extension.
class TabEvents implements TabObserver {
  private readonly tracked = new WeakSet<WebContents>();

  constructor(
    private readonly service: ExtensionService,
    private readonly window: ExtensionWindow,
  ) {}

  ready(tab: Tab) {
    if (!this.service.active) return;
    const ref = { window: this.window, tab };
    this.track(tab);
    this.service.broadcast("tabs.onCreated", (extension) => [this.service.tabInfo(extension, ref)]);
    if (this.window.host.tabs.active === tab) {
      this.service.sidePanels.tabActivated(this.window);
      this.announceActivated(tab);
    }
  }

  // Tabs are only watched once an extension is installed; the ones open by then start being watched here.
  trackOpenTabs() {
    for (const tab of this.window.host.tabs.all()) this.track(tab);
  }

  private track(tab: Tab) {
    const contents = this.service.contentsOf(tab);
    if (!contents || this.tracked.has(contents)) return;
    this.tracked.add(contents);
    const extras = this.service.tabStates.get(contents.id);
    const committed = committedUrl(contents);
    extras.reportedUrl = committed;
    extras.committed = committed !== "";
    extras.pendingUrl = committed ? null : (canonicalUrl(tab.url)?.href ?? tab.url);
    this.watchContents(contents, tab);
    this.service.tabContentsReady(contents, { window: this.window, tab });
  }

  updated(tab: Tab, previous: WebViewState) {
    if (tab.contentsId === null || !this.service.active) return;
    const next = tab.state;
    const extras = this.service.tabStates.get(tab.contentsId);
    const change: chrome.tabs.OnUpdatedInfo = {};
    if (next.loading !== previous.loading) change.status = next.loading ? "loading" : "complete";
    const shownUrl = next.loading && extras.pendingUrl ? extras.pendingUrl : next.url;
    if (shownUrl !== extras.reportedUrl && (change.status === "loading" || next.url !== previous.url)) {
      change.url = shownUrl;
      extras.reportedUrl = shownUrl;
    }
    if (!next.title && previous.title) change.title = next.url;
    if (next.audible !== previous.audible) change.audible = next.audible;
    if (next.muted !== previous.muted) change.mutedInfo = { muted: next.muted };
    if (next.favicon !== previous.favicon) {
      const url = next.favicon ? extras.faviconCandidates[0] : undefined;
      if (url !== extras.favIconUrl) {
        extras.favIconUrl = url;
        if (url) change.favIconUrl = url;
      }
    }
    if (Object.keys(change).length === 0) return;
    this.service.actions.tabNavigated(tab, change.url !== undefined);
    this.announce(tab, change);
  }

  announce(tab: Tab, change: chrome.tabs.OnUpdatedInfo) {
    if (tab.contentsId === null) return;
    const ref = { window: this.window, tab };
    this.service.broadcast("tabs.onUpdated", (extension) => {
      const info = this.service.tabInfo(extension, ref);
      const visible = visibleTabChange(change, info);
      return visible ? [info.id, visible, info] : null;
    });
  }

  activated(tab: Tab) {
    this.service.sidePanels.tabActivated(this.window);
    if (tab.contentsId === null) return;
    this.service.reloadDiscarded({ window: this.window, tab });
    this.announceActivated(tab);
  }

  private announceActivated(tab: Tab) {
    const ids = { tabId: tab.contentsId!, windowId: this.window.id };
    this.service.broadcast("tabs.onActivated", () => [ids]);
    this.service.broadcast("tabs.onActiveChanged", () => [ids.tabId, { windowId: ids.windowId }]);
    this.service.broadcast("tabs.onSelectionChanged", () => [ids.tabId, { windowId: ids.windowId }]);
    this.service.broadcast("tabs.onHighlighted", () => [{ windowId: ids.windowId, tabIds: [ids.tabId] }]);
    this.service.broadcast("tabs.onHighlightChanged", () => [{ windowId: ids.windowId, tabIds: [ids.tabId] }]);
    this.service.actions.tabActivated();
  }

  moved(tab: Tab, from: number, to: number) {
    if (tab.contentsId === null) return;
    const info = { windowId: this.window.id, fromIndex: from, toIndex: to };
    this.service.broadcast("tabs.onMoved", () => [tab.contentsId, info]);
  }

  removed(tab: Tab, isWindowClosing = false) {
    if (tab.contentsId === null) return;
    const id = tab.contentsId;
    this.service.tabStates.delete(id);
    this.service.forgetOverride(id);
    this.service.actions.tabRemoved(id);
    this.service.sidePanels.tabRemoved(this.window, id);
    const info = { windowId: this.window.id, isWindowClosing };
    this.service.broadcast("tabs.onRemoved", () => [id, info]);
  }

  private watchContents(contents: WebContents, tab: Tab) {
    const extras = () => this.service.tabStates.peek(contents.id);
    // Runs before the pane's own listener, so the pending URL is known when loading starts.
    contents.prependListener("did-start-navigation", (details) => {
      const state = extras();
      if (state && details.isMainFrame && !details.isSameDocument) state.pendingUrl = details.url;
    });
    const settled = () => {
      const state = extras();
      if (state) state.pendingUrl = null;
    };
    const committed = () => {
      const state = extras();
      if (state) state.committed = true;
      settled();
    };
    contents.prependListener("did-navigate", committed);
    contents.prependListener("did-stop-loading", committed);
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (!isMainFrame) return;
      // Like Chrome, a failed load shows an error page at its URL; only a cancelled one leaves the tab where it was.
      if (code === ERR_ABORTED) settled();
      else committed();
    });
    contents.on("page-favicon-updated", (_event, favicons) => {
      const state = extras();
      if (state) state.faviconCandidates = favicons;
    });
    contents.on("page-title-updated", (_event, title) => {
      if (extras()) this.announce(tab, { title: title || tab.state.url });
    });
  }
}
