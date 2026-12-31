import fs from "node:fs";
import path from "node:path";

import { app } from "electron";
import type { Session, WebContents } from "electron";

import type { PageHost } from "../../web/host";
import type { WebViewState } from "../../web/types";
import { canonicalUrl } from "../canonical-url";
import { NEW_TAB_URL } from "../create";
import { extensionIcon } from "../icons";
import type { AppCalls, AttachedView, EngineOptions, NotificationData, Placement, Snapshot, ViewPlace } from "../link";
import { asManifest } from "../manifest";
import type { Records, StoredExtension } from "../records";
import { readManifestFile } from "../records";
import type { ExtensionPage, TabId, WindowId } from "../types";
import { ActionStore } from "./action";
import { EventHub } from "./events";
import type { EventFilterMatch } from "./events";
import { ExtensionManagement } from "./manage";
import { LoadedExtension } from "./loaded";
import { MenuStore } from "./menus";
import { PrivacyStore } from "./privacy";
import { listenForUserActivation } from "./user-activation";
import { measurePopup } from "./popup-size";
import { Router } from "./router";
import { SenderTabs } from "./sender-tabs";
import { SidePanelStore } from "./side-panel";
import { TabStates } from "./tab-state";
import type { Caller } from "./router";
import { ExtensionWindow, movedTab } from "./window";
import type { Tab, TabRef, WindowType } from "./window";

interface Surface {
  page: ExtensionPage;
  window: ExtensionWindow;
  contents: WebContents | null;
}

export const WINDOW_ID_NONE = -1;
export const WINDOW_ID_CURRENT = -2;

const OPEN_TIMEOUT_MS = 20_000;
const CHANGE_TIMEOUT_MS = 1_000;
const FIRST_LOAD_LIMIT_MS = 10_000;

export function preloadPath(name: string): string {
  const file = [path.join(__dirname, "..", "..", name), path.join(__dirname, name)].find((candidate) => fs.existsSync(candidate));
  if (!file) throw new Error(`${name} is missing from pixel's build`);
  return file;
}

function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export class ExtensionService {
  readonly router: Router;
  readonly events: EventHub;
  readonly actions: ActionStore;
  readonly manager: ExtensionManagement;
  readonly senderTabs: SenderTabs;
  readonly menus: MenuStore;
  readonly sidePanels: SidePanelStore;
  readonly privacy: PrivacyStore;
  readonly loaded = new Map<string, LoadedExtension>();
  readonly errors = new Map<string, string[]>();
  readonly loadErrors = new Map<string, string>();
  readonly tabStates = new TabStates();
  private readonly overriddenPages = new Map<number, string>();
  private readonly windows = new Map<WindowId, ExtensionWindow>();
  private readonly popupTypes = new Set<WindowId>();
  private readonly surfaces = new Map<string, Surface>();
  private readonly waiters = new Set<{ there(): boolean; resolve(): void }>();
  private readonly notificationClicks = new Map<string, () => void>();
  private nextNotification = 1;
  private readonly openers = new Map<TabId, TabId>();
  private readonly removedTabs: { window: ExtensionWindow; tab: Tab }[] = [];
  private readonly listeners = new Set<() => void>();
  private nextWindowId = 1;
  private popupSerial = 1;
  private lastFocusedKey: WindowId | null = null;
  private focusedWindowId: number | null = null;
  private flushing = false;
  private snapshotDue = false;
  readonly ready: Promise<void>;
  private activated = false;
  private readonly activateListeners: (() => void)[] = [];
  private readonly loadListeners = new Set<(extension: LoadedExtension) => void>();
  private readonly unloadListeners = new Set<(id: string) => void>();
  private readonly uninstallListeners = new Set<(id: string) => void>();
  private readonly contentsListeners = new Set<(contents: WebContents, ref: TabRef) => void>();
  private readonly tabEvents = new TabEvents(this);

  constructor(
    readonly session: Session,
    readonly app: AppCalls,
    readonly records: Records,
    readonly options: EngineOptions,
  ) {
    this.router = new Router(session, (id) => this.loaded.get(id) ?? null);
    this.events = new EventHub(session, this.router, records, (id) => this.loaded.has(id));
    this.actions = new ActionStore(this);
    this.manager = new ExtensionManagement(this);
    this.senderTabs = new SenderTabs(this);
    this.menus = new MenuStore(this);
    this.sidePanels = new SidePanelStore(this);
    this.privacy = new PrivacyStore(this);
    listenForUserActivation();
    this.ready = this.loadAll();
  }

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
    for (const { tab } of this.allTabs()) this.tabEvents.track(tab);
    for (const listener of this.activateListeners.splice(0)) listener();
  }

  get active(): boolean {
    return this.activated;
  }

  onChange(listener: () => void): () => void {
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

  onUninstall(listener: (id: string) => void): () => void {
    this.uninstallListeners.add(listener);
    return () => this.uninstallListeners.delete(listener);
  }

  private tell<T extends unknown[]>(listeners: Iterable<(...args: T) => void>, ...args: T) {
    for (const listener of [...listeners]) {
      try {
        listener(...args);
      } catch (error) {
        console.error(error);
      }
    }
  }

  uninstalled(id: string) {
    this.tell(this.uninstallListeners, id);
  }

  onTabContents(listener: (contents: WebContents, ref: TabRef) => void): () => void {
    this.contentsListeners.add(listener);
    for (const ref of this.allTabs()) this.tell([listener], ref.tab.contents, ref);
    return () => this.contentsListeners.delete(listener);
  }

  tabContentsReady(ref: TabRef) {
    this.tell(this.contentsListeners, ref.tab.contents, ref);
  }

  changed() {
    this.tell(this.listeners);
    if (this.snapshotDue) return;
    this.snapshotDue = true;
    setImmediate(() => this.sendSnapshot());
  }

  sendSnapshot() {
    this.snapshotDue = false;
    this.app.changed(this.snapshot());
  }

  private snapshot(): Snapshot {
    const tabs = this.allTabs();
    return {
      loaded: [...this.loaded.keys()],
      loadErrors: Object.fromEntries(this.loadErrors),
      errors: Object.fromEntries(this.errors),
      actions: this.actions.snapshot(tabs),
      tabs: tabs.map(({ window, tab }) => [tab.id, window.key]),
      openPanels: this.allWindows().flatMap((window) => {
        const id = this.sidePanels.showingExtension(window);
        return id ? [[window.key, id] as [WindowId, string]] : [];
      }),
      addresses: tabs.flatMap(({ tab }) => {
        const url = this.replacedPage(tab.contentsId, tab.state.url);
        return url ? [[tab.id, url] as [TabId, string]] : [];
      }),
      privacy: this.privacy.snapshot(),
    };
  }

  private async loadAll() {
    await app.whenReady();
    const records = this.records.list();
    if (records.length > 0) this.activate();
    await Promise.all(
      records
        .filter((record) => record.enabled)
        .map(async (record) => {
          const extension = await this.manager.start(record).catch(() => null);
          if (extension && record.announcedVersion !== null) this.events.dispatch(extension.id, "runtime.onStartup", []);
        }),
    );
    this.sendSnapshot();
  }

  async load(record: StoredExtension): Promise<LoadedExtension> {
    this.activate();
    if (this.loaded.has(record.id)) await this.unload(record.id);
    let electronExtension: Electron.Extension;
    try {
      readManifestFile(record.path);
      electronExtension = await this.session.extensions.loadExtension(record.path, { allowFileAccess: record.allowFileAccess });
      if (electronExtension.id !== record.id) {
        this.session.extensions.removeExtension(electronExtension.id);
        throw new Error(`The extension's id changed from ${record.id} to ${electronExtension.id}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.loadErrors.set(record.id, message);
      this.app.error(record.id, message);
      this.changed();
      throw error;
    }
    if (record.name !== electronExtension.name || record.version !== electronExtension.version) {
      record = this.records.update(record.id, { name: electronExtension.name, version: electronExtension.version }) ?? record;
    }
    this.session.extensions.setUserScriptsAllowed(record.id, record.allowUserScripts);
    const extension = new LoadedExtension(record, asManifest(electronExtension.manifest));
    this.loaded.set(extension.id, extension);
    this.loadErrors.delete(extension.id);
    this.events.extensionLoaded(extension.id);
    this.actions.extensionLoaded(extension);
    this.tell(this.loadListeners, extension);
    this.changed();
    return extension;
  }

  collectsErrors(id: string): boolean {
    return this.records.get(id)?.collectErrors ?? false;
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
    this.tell(this.unloadListeners, id);
    this.events.extensionUnloaded(id);
    this.actions.extensionUnloaded(id);
    for (const surface of [...this.surfaces.values()]) if (surface.page.extensionId === id && surface.page.kind === "popup") this.closePopup(surface.window);
    for (const ref of this.allTabs()) {
      if (ref.tab.state.url.startsWith(extension.baseUrl)) void this.closeTab(ref).catch(() => {});
    }
    try {
      this.session.extensions.removeExtension(id);
    } catch {}
    this.changed();
  }

  async refresh() {
    const records = this.records.list();
    const wanted = new Map(records.filter((record) => record.enabled).map((record) => [record.id, record]));
    for (const id of [...this.loaded.keys()]) {
      if (wanted.has(id)) continue;
      await this.unload(id);
      if (!records.some((record) => record.id === id)) this.uninstalled(id);
    }
    for (const record of wanted.values()) {
      const current = this.loaded.get(record.id);
      if (!current || current.record.version !== record.version || current.path !== record.path) {
        await this.manager.start(record).catch(() => {});
      }
    }
    this.refreshRecords();
  }

  refreshRecords() {
    for (const extension of this.loaded.values()) {
      const record = this.records.get(extension.id);
      if (!record) continue;
      const wasOnToolbar = extension.record.onToolbar;
      extension.record = record;
      extension.refreshPermissions();
      if (wasOnToolbar !== record.onToolbar) this.dispatch(extension.id, "action.onUserSettingsChanged", [{ isOnToolbar: record.onToolbar }]);
    }
    this.changed();
  }

  get(id: string): LoadedExtension | null {
    return this.loaded.get(id) ?? null;
  }

  attach(host: PageHost, placement: Placement): AttachedView {
    const attached = placement.kind === "tab" ? this.attachTab(host, placement.tab) : this.attachSurface(host, placement.key);
    return { ready: within(this.ready, FIRST_LOAD_LIMIT_MS).then(() => {}), ...attached };
  }

  private attachSurface(host: PageHost, key: string): Omit<AttachedView, "ready"> {
    const surface = this.surfaces.get(key);
    const contents = host.webContents;
    if (surface) {
      surface.contents = contents;
      if (surface.page.kind === "sidePanel") this.sidePanels.mounted(surface.window, key, contents);
      else measurePopup(contents, (state) => this.app.surfaceChanged(key, state));
      contents.once("destroyed", () => {
        if (this.surfaces.get(key)?.contents === contents) this.surfaces.delete(key);
      });
    }
    return { place: () => {}, stateChanged: () => {}, resized: () => {}, rewrite: (url) => url };
  }

  private attachTab(host: PageHost, place: ViewPlace): Omit<AttachedView, "ready"> {
    const contents = host.webContents;
    const tab: Tab = {
      id: place.id,
      host,
      contents,
      contentsId: contents.id,
      url: host.currentState.url,
      openerId: this.openers.get(place.id) ?? place.openerTabId ?? null,
      state: host.currentState,
      place,
      lastAccessed: Date.now(),
      announced: false,
    };
    this.openers.delete(place.id);
    let window = this.windowFor(place.windowId);
    window.add(tab);
    if (this.activated) this.tabEvents.track(tab);
    this.schedule();
    contents.once("destroyed", () => {
      window.delete(tab);
      this.removedTabs.push({ window, tab });
      this.schedule();
    });
    return {
      place: (next) => {
        if (next.kind !== "tab") return;
        const target = this.windowFor(next.tab.windowId);
        if (target !== window) {
          window.delete(tab);
          target.add(tab);
          window = target;
        }
        tab.place = next.tab;
        this.schedule();
      },
      stateChanged: (previous) => {
        tab.state = host.currentState;
        this.tabEvents.updated({ window, tab }, previous);
      },
      resized: () => {
        if (window.active === tab) this.broadcast("windows.onBoundsChanged", () => [this.windowInfo(window, false)]);
      },
      rewrite: (url) => this.rewriteNewTab(contents.id, url),
    };
  }

  private rewriteNewTab(contentsId: number, url: string): string {
    if (canonicalUrl(url)?.origin !== "chrome://newtab") return url;
    const target = this.newTabPage();
    if (!target) return url;
    this.overriddenPages.set(contentsId, target);
    return target;
  }

  newTabPage(): string | null {
    let found: string | null = null;
    for (const extension of this.loaded.values()) {
      const file = extension.manifest.chrome_url_overrides?.newtab;
      if (file) found = extension.url(file) ?? found;
    }
    return found;
  }

  private windowFor(key: WindowId): ExtensionWindow {
    let window = this.windows.get(key);
    if (!window) {
      const type: WindowType = this.popupTypes.has(key) ? "popup" : "normal";
      window = new ExtensionWindow(this.nextWindowId++, key, type);
      this.windows.set(key, window);
    }
    return window;
  }

  private schedule() {
    if (this.flushing) return;
    this.flushing = true;
    setImmediate(() => {
      this.flushing = false;
      this.flush();
    });
  }

  private flush() {
    const windows = [...this.windows.values()];
    for (const window of windows) {
      if (window.announced || window.all().length === 0) continue;
      window.announced = true;
      this.broadcast("windows.onCreated", () => [this.windowInfo(window, false)]);
    }
    for (const { window, tab } of this.removedTabs.splice(0)) this.tabEvents.removed(window, tab, window.all().length === 0);
    for (const window of windows) this.flushTabs(window);
    for (const window of windows) if (window.all().length === 0) this.removeWindow(window);
    this.flushFocus();
    this.senderTabs.changed();
    this.changed();
    for (const waiter of [...this.waiters]) if (waiter.there()) waiter.resolve();
  }

  private flushTabs(window: ExtensionWindow) {
    const now = window.all();
    for (const tab of now) this.tabEvents.created({ window, tab });
    const moved = movedTab(
      window.order.filter((tab) => now.includes(tab)),
      now.filter((tab) => window.order.includes(tab)),
    );
    if (moved) this.tabEvents.moved(window, moved.tab, moved.from, moved.to);
    window.order = now;
    const active = window.active;
    if (!active || active === window.activeTab) return;
    window.activeTab = active;
    this.tabEvents.activated({ window, tab: active });
  }

  private flushFocus() {
    const focused = [...this.windows.values()].filter((window) => window.focused);
    const next = focused.find((window) => window.id !== this.focusedWindowId) ?? focused[0] ?? null;
    if (next?.type === "normal") this.lastFocusedKey = next.key;
    if ((next?.id ?? null) === this.focusedWindowId) return;
    this.focusedWindowId = next?.id ?? null;
    this.broadcast("windows.onFocusChanged", () => [next?.id ?? WINDOW_ID_NONE]);
  }

  private removeWindow(window: ExtensionWindow) {
    this.windows.delete(window.key);
    this.popupTypes.delete(window.key);
    if (this.lastFocusedKey === window.key) this.lastFocusedKey = null;
    this.sidePanels.windowRemoved(window);
    for (const [key, surface] of [...this.surfaces]) if (surface.window === window) this.surfaces.delete(key);
    if (window.announced) this.broadcast("windows.onRemoved", () => [window.id]);
  }

  allWindows(): ExtensionWindow[] {
    return [...this.windows.values()].filter((window) => window.all().length > 0);
  }

  window(id: number): ExtensionWindow | null {
    return this.allWindows().find((window) => window.id === id) ?? null;
  }

  lastFocusedWindow(): ExtensionWindow | null {
    const normal = this.allWindows().filter((window) => window.type === "normal");
    return normal.find((window) => window.key === this.lastFocusedKey) ?? normal[normal.length - 1] ?? null;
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
    return typeof windowId === "number" ? this.window(windowId) : null;
  }

  windowForContents(contentsId: number): ExtensionWindow | null {
    return this.tabRef(contentsId)?.window ?? this.surface(contentsId)?.window ?? null;
  }

  surface(contentsId: number): Surface | null {
    for (const surface of this.surfaces.values()) if (surface.contents?.id === contentsId) return surface;
    return null;
  }

  addSurface(window: ExtensionWindow, page: ExtensionPage) {
    this.surfaces.set(page.key, { page, window, contents: null });
  }

  pageFor(window: ExtensionWindow, extension: LoadedExtension, kind: ExtensionPage["kind"], url: string, tab: Tab | null, key: string): ExtensionPage {
    return {
      key,
      kind,
      extensionId: extension.id,
      name: (kind === "sidePanel" && extension.manifest.short_name) || extension.name,
      icon: extensionIcon(extension, 32),
      url,
      tabId: tab?.id ?? null,
      windowId: window.key,
    };
  }

  async openPopup(window: ExtensionWindow, extension: LoadedExtension, url: string) {
    this.closePopup(window);
    const page = this.pageFor(window, extension, "popup", url, window.active, `popup:${this.popupSerial++}`);
    this.addSurface(window, page);
    try {
      await this.app.openPopup(page);
    } catch (error) {
      this.surfaces.delete(page.key);
      throw error;
    }
  }

  closePopup(window: ExtensionWindow) {
    for (const [key, surface] of [...this.surfaces]) {
      if (surface.window !== window || surface.page.kind !== "popup") continue;
      this.surfaces.delete(key);
      void this.app.closePopup(surface.page);
    }
  }

  closeSurface(key: string) {
    const surface = this.surfaces.get(key);
    if (!surface) return;
    if (surface.page.kind === "sidePanel") this.sidePanels.closedByApp(surface.window, key);
    else this.surfaces.delete(key);
  }

  forgetSurface(key: string) {
    this.surfaces.delete(key);
  }

  tab(id: TabId): TabRef | null {
    for (const window of this.windows.values()) {
      const tab = window.get(id);
      if (tab) return { window, tab };
    }
    return null;
  }

  tabRef(contentsId: number): TabRef | null {
    for (const window of this.windows.values()) {
      const tab = window.byContentsId(contentsId);
      if (tab) return { window, tab };
    }
    return null;
  }

  allTabs(): TabRef[] {
    return [...this.windows.values()].flatMap((window) => window.all().map((tab) => ({ window, tab })));
  }

  contentsOf(tab: Tab): WebContents | null {
    return tab.contents.isDestroyed() ? null : tab.contents;
  }

  async openTab(request: {
    window: ExtensionWindow | null;
    url: string | null;
    active: boolean;
    index?: number;
    opener?: Tab | null;
    extensionId: string;
  }): Promise<TabRef> {
    const target = request.window?.type === "popup" ? this.lastFocusedWindow() : request.window;
    const id = await this.app.createTab({
      url: request.url,
      active: request.active,
      windowId: target?.key ?? null,
      extensionId: request.extensionId,
      ...(request.index !== undefined ? { index: request.index } : {}),
      ...(request.opener ? { openerTabId: request.opener.id } : {}),
    });
    if (request.opener && !this.tab(id)) this.openers.set(id, request.opener.id);
    await this.until(() => this.tab(id)?.tab.announced === true, OPEN_TIMEOUT_MS);
    const ref = this.tab(id);
    if (!ref) throw new Error("The new tab did not open.");
    return ref;
  }

  async openWindow(request: {
    type: WindowType;
    url: string | null;
    focused: boolean;
    width?: number;
    height?: number;
    opener: ExtensionWindow | null;
    extension: LoadedExtension;
    showsAddress?: boolean;
  }): Promise<ExtensionWindow> {
    const windowsBefore = new Set(this.windows.keys());
    const tabsBefore = new Set(this.allTabs().map(({ tab }) => tab));
    const key = await this.app.createWindow({
      type: request.type,
      url: request.url,
      focused: request.focused,
      ...(request.width !== undefined ? { width: request.width } : {}),
      ...(request.height !== undefined ? { height: request.height } : {}),
      openerWindowId: request.opener?.key ?? null,
      extensionId: request.extension.id,
      extensionName: request.extension.name,
      showsAddress: request.showsAddress ?? false,
    });
    if (request.type === "popup") {
      this.popupTypes.add(key);
      const open = this.windows.get(key);
      if (open) open.type = "popup";
    }
    const opened = (tab: Tab) => tab.announced && !tabsBefore.has(tab);
    await this.until(() => this.windows.get(key)?.all().some(opened) ?? false, windowsBefore.has(key) ? CHANGE_TIMEOUT_MS : OPEN_TIMEOUT_MS);
    const window = this.windows.get(key);
    if (!window) throw new Error("The new window did not open.");
    return window;
  }

  private async until(there: () => boolean, limitMs: number) {
    if (there()) return;
    let waiter: { there(): boolean; resolve(): void } | null = null;
    const waiting = new Promise<void>((resolve) => {
      waiter = { there, resolve };
      this.waiters.add(waiter);
    });
    await within(waiting, limitMs);
    this.waiters.delete(waiter!);
  }

  async closeTab({ window, tab }: TabRef) {
    if (window.type === "popup") await this.app.closeWindow(window.key);
    else await this.app.closeTab(tab.id);
    await this.until(() => this.tab(tab.id)?.tab !== tab, CHANGE_TIMEOUT_MS);
  }

  async activateTab({ window, tab }: TabRef) {
    if (window.active === tab) return;
    await this.app.activateTab(tab.id);
    await this.until(() => window.activeTab === tab, CHANGE_TIMEOUT_MS);
  }

  async moveTab({ window, tab }: TabRef, index: number) {
    const last = window.all().length - 1;
    const target = index < 0 ? last : Math.min(index, last);
    if (window.all()[target] === tab) return;
    await this.app.moveTab(tab.id, target);
    await this.until(() => window.order[target] === tab, CHANGE_TIMEOUT_MS);
  }

  navigate(tab: Tab, url: string) {
    this.tabStates.get(tab.contentsId).navigatingFromExtension = true;
    void this.contentsOf(tab)?.loadURL(this.rewriteNewTab(tab.contentsId, url)).catch(() => {});
  }

  async notify(notification: Omit<NotificationData, "key">, onButton: () => void) {
    const key = String(this.nextNotification++);
    if (notification.button !== null) this.notificationClicks.set(key, onButton);
    await this.app.notify({ ...notification, key });
  }

  notificationClicked(key: string) {
    const run = this.notificationClicks.get(key);
    this.notificationClicks.delete(key);
    run?.();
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

  windowInfo(window: ExtensionWindow, populate: boolean, extension?: LoadedExtension): chrome.windows.Window {
    const { width, height } = window.size;
    const info: chrome.windows.Window = {
      id: window.id,
      focused: window.id === this.focusedWindowId,
      top: 0,
      left: 0,
      width,
      height,
      incognito: false,
      type: window.type,
      state: "normal",
      alwaysOnTop: false,
    };
    if (populate && extension) {
      info.tabs = window.all().map((tab) => this.tabInfo(extension, { window, tab }));
    }
    return info;
  }

  tabInfo(extension: LoadedExtension, { window, tab }: TabRef): chrome.tabs.Tab {
    const active = window.active === tab;
    const contents = this.contentsOf(tab);
    const extras = this.tabStates.peek(tab.contentsId);
    const committed = extras && !extras.committed ? "" : tab.state.url;
    const pending = extras?.pendingUrl;
    const url = this.replacedPage(tab.contentsId, committed) ?? committed;
    const pendingUrl = pending && pending !== committed ? (this.replacedPage(tab.contentsId, pending) ?? pending) : undefined;
    const info: chrome.tabs.Tab = {
      id: tab.contentsId,
      index: window.all().indexOf(tab),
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
      width: contents ? window.size.width : 0,
      height: contents ? window.size.height : 0,
      lastAccessed: tab.lastAccessed,
      url,
      title: tab.state.title || url || pendingUrl || "",
    };
    if (pendingUrl) info.pendingUrl = pendingUrl;
    if (extras?.favIconUrl) info.favIconUrl = extras.favIconUrl;
    const opener = tab.openerId !== null ? window.get(tab.openerId) : null;
    if (opener) info.openerTabId = opener.contentsId;
    return this.scrubTab(extension, info);
  }

  forgetOverride(contentsId: number) {
    this.overriddenPages.delete(contentsId);
  }

  replacedPage(contentsId: number, url: string): string | null {
    return this.overriddenPages.get(contentsId) === url ? NEW_TAB_URL : null;
  }

  reloadDiscarded({ tab }: TabRef) {
    const extras = this.tabStates.peek(tab.contentsId);
    if (!extras?.discarded) return;
    extras.discarded = false;
    this.contentsOf(tab)?.reload();
  }

  whenCommitted(tab: Tab): Promise<void> {
    const contents = this.contentsOf(tab);
    if (!contents || this.tabStates.peek(tab.contentsId)?.committed) return Promise.resolve();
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

  tabChanged(ref: TabRef, change: chrome.tabs.OnUpdatedInfo) {
    this.tabEvents.announce(ref, change);
  }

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

const NOT_SPLIT: object = { splitViewId: -1 };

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

function committedUrl(contents: WebContents): string {
  try {
    return contents.mainFrame.url;
  } catch {
    return "";
  }
}

class TabEvents {
  private readonly tracked = new WeakSet<WebContents>();

  constructor(private readonly service: ExtensionService) {}

  track(tab: Tab) {
    const { contents } = tab;
    if (this.tracked.has(contents) || contents.isDestroyed()) return;
    this.tracked.add(contents);
    const extras = this.service.tabStates.get(contents.id);
    const committed = committedUrl(contents);
    extras.reportedUrl = committed;
    extras.committed = committed !== "";
    extras.pendingUrl = committed ? null : (canonicalUrl(tab.url)?.href ?? tab.url);
    this.watchContents(contents, tab);
    const ref = this.service.tabRef(contents.id);
    if (ref) this.service.tabContentsReady(ref);
  }

  created(ref: TabRef) {
    if (ref.tab.announced) return;
    ref.tab.announced = true;
    if (this.service.active) this.service.broadcast("tabs.onCreated", (extension) => [this.service.tabInfo(extension, ref)]);
  }

  updated(ref: TabRef, previous: WebViewState) {
    if (!this.service.active) return;
    this.created(ref);
    const { tab } = ref;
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
    if (next.url !== previous.url) this.service.changed();
    this.announce(ref, change);
  }

  announce(ref: TabRef, change: chrome.tabs.OnUpdatedInfo) {
    this.service.broadcast("tabs.onUpdated", (extension) => {
      const info = this.service.tabInfo(extension, ref);
      const visible = visibleTabChange(change, info);
      return visible ? [info.id, visible, info] : null;
    });
  }

  activated(ref: TabRef) {
    const { window, tab } = ref;
    tab.lastAccessed = Date.now();
    this.service.closePopup(window);
    this.service.sidePanels.tabActivated(window);
    this.service.reloadDiscarded(ref);
    const ids = { tabId: tab.contentsId, windowId: window.id };
    this.service.broadcast("tabs.onActivated", () => [ids]);
    this.service.broadcast("tabs.onActiveChanged", () => [ids.tabId, { windowId: ids.windowId }]);
    this.service.broadcast("tabs.onSelectionChanged", () => [ids.tabId, { windowId: ids.windowId }]);
    this.service.broadcast("tabs.onHighlighted", () => [{ windowId: ids.windowId, tabIds: [ids.tabId] }]);
    this.service.broadcast("tabs.onHighlightChanged", () => [{ windowId: ids.windowId, tabIds: [ids.tabId] }]);
  }

  moved(window: ExtensionWindow, tab: Tab, from: number, to: number) {
    this.service.broadcast("tabs.onMoved", () => [tab.contentsId, { windowId: window.id, fromIndex: from, toIndex: to }]);
  }

  removed(window: ExtensionWindow, tab: Tab, isWindowClosing: boolean) {
    const id = tab.contentsId;
    this.service.tabStates.delete(id);
    this.service.forgetOverride(id);
    this.service.actions.tabRemoved(id);
    this.service.sidePanels.tabRemoved(window, id);
    if (tab.announced) this.service.broadcast("tabs.onRemoved", () => [id, { windowId: window.id, isWindowClosing }]);
  }

  private watchContents(contents: WebContents, tab: Tab) {
    const extras = () => this.service.tabStates.peek(contents.id);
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
      if (code === ERR_ABORTED) settled();
      else committed();
    });
    contents.on("page-favicon-updated", (_event, favicons) => {
      const state = extras();
      if (state) state.faviconCandidates = favicons;
    });
    contents.on("page-title-updated", (_event, title) => {
      const ref = this.service.tabRef(contents.id);
      if (extras() && ref) this.announce(ref, { title: title || tab.state.url });
    });
  }
}
