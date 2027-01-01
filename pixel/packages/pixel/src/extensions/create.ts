import fs from "node:fs";
import path from "node:path";

import type { Page } from "../page";
import type { EngineKeyEvent } from "../react";
import { browserHost } from "../web/provider";
import { chordFromEvent, parseChord, sameChord } from "./chords";
import type { Chord } from "./chords";
import { activeCommands, chromeShortcutText, commandsFor, listCommands, parseChromeShortcut } from "./commands";
import type { ActiveCommand } from "./commands";
import { extensionIcon } from "./icons";
import { ExtensionError, Installer, newRecord } from "./install";
import { EMPTY_SNAPSHOT } from "./link";
import type { AppCalls, EngineCalls, EngineOptions, MenuItemData, NotificationData, Snapshot, SurfaceState } from "./link";
import { asManifest, grantedByInstall, optionsPage, permissionWarnings, requiredPermissions } from "./manifest";
import type { Manifest } from "./manifest";
import { Omnibox } from "./omnibox";
import type { OmniboxInput, OmniboxKeyword } from "./omnibox";
import { AppRecords, checkManifest, directoryDisplayName, extensionIdForDirectory, readManifestFile } from "./records";
import type { StoredExtension } from "./records";
import type {
  ExtensionAction,
  ExtensionCommand,
  ExtensionInfo,
  ExtensionMenuItem,
  ExtensionPage,
  ExtensionsOptions,
  InstallOptions,
  InstallResult,
  PromptRequest,
  Rgba,
  TabId,
  UpdateResult,
  WindowId,
} from "./types";

export const DEFAULT_BADGE: Rgba = [96, 99, 106, 255];
const WHITE: Rgba = [255, 255, 255, 255];

export interface Extensions {
  ready(): Promise<void>;
  list(): ExtensionInfo[];
  get(id: string): ExtensionInfo | null;
  install(target: string, options?: InstallOptions): Promise<InstallResult | null>;
  loadUnpacked(directory: string, options?: { enabled?: boolean }): Promise<InstallResult>;
  setEnabled(id: string, enabled: boolean, options?: { windowId?: WindowId | null }): Promise<boolean>;
  reload(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  update(id?: string): Promise<UpdateResult[]>;
  refresh(): Promise<void>;
  setOnToolbar(id: string, onToolbar: boolean): void;
  setShortcut(id: string, command: string, shortcut: string): void;
  setAllowUserScripts(id: string, allowed: boolean): Promise<void>;
  setCollectErrors(id: string, collect: boolean): void;
  clearErrors(id: string): void;
  onChange(listener: () => void): () => void;
  actions(tabId: TabId | null): ExtensionAction[];
  menuItems(tabId: TabId, params: Electron.ContextMenuParams): Promise<ExtensionMenuItem[]>;
  actionMenuItems(tabId: TabId, extensionId: string): Promise<ExtensionMenuItem[]>;
  commands(id: string): ExtensionCommand[];
  handleKey(event: EngineKeyEvent, tabId: TabId | null): boolean;
  keywords(): OmniboxKeyword[];
  startKeyword(keyword: OmniboxKeyword, onChange: () => void): OmniboxInput;
  newTabUrl(): string | null;
  addressOf(tabId: TabId): string | null;
  privacySetting(key: string): boolean | null;
  setPrivacyDefault(key: string, value: boolean): void;
}

export interface PanelStore {
  focusRequested: Set<string>;
  onFocus: Map<string, () => void>;
  onDispose: Map<string, () => void>;
  pages: Map<string, Page>;
  mounted: Set<string>;
}

function unsupported(what: string): Error {
  return new Error(`This app does not support ${what}.`);
}

function missing(id: string): Error {
  return new Error(`No extension with id ${id}`);
}

export class ExtensionController implements Extensions, AppCalls {
  readonly records: AppRecords;
  readonly engineOptions: EngineOptions;
  readonly panels: PanelStore = { focusRequested: new Set(), onFocus: new Map(), onDispose: new Map(), pages: new Map(), mounted: new Set() };
  readonly installer: Installer;
  private engine: EngineCalls | null = null;
  private starting: Promise<void> | null = null;
  version = 0;
  private readonly surfaces = new Map<string, SurfaceState>();
  private readonly surfaceListeners = new Set<() => void>();
  private snapshot: Snapshot = EMPTY_SNAPSHOT;
  private readonly omniboxInputs = new Omnibox(() => this.engine);
  private readonly listeners = new Set<() => void>();
  private readonly manifests = new Map<string, { stamp: number; manifest: Manifest | null }>();
  private readonly reserved: Chord[];
  private active: ActiveCommand[] | null = null;
  private infos: ExtensionInfo[] | null = null;

  constructor(readonly options: ExtensionsOptions) {
    this.records = new AppRecords(options.state);
    this.reserved = (options.reservedShortcuts ?? []).map(parseChord).filter((chord): chord is Chord => chord !== null);
    this.installer = new Installer({
      records: this.records,
      engine: () => this.engine,
      prompt: (request) => this.ask(request),
      changed: () => this.notifyChanged(),
    });
    const native = options.nativeMessaging;
    this.engineOptions = {
      partition: options.partition ?? null,
      storeName: options.webStore?.name ?? null,
      nativeMessaging: native ? { directories: native === true ? null : native.directories } : null,
      systemNotifications: options.systemNotifications ?? true,
    };
    if (browserHost) this.starting = this.startIn(browserHost);
  }

  private run(id: string | null, call: (engine: EngineCalls) => unknown) {
    const { engine } = this;
    if (!engine) return;
    void (async () => call(engine))().catch((error: unknown) => {
      if (this.engine === engine) this.error(id ?? "", error instanceof Error ? error.message : String(error));
    });
  }

  private async startIn({ app, startExtensions }: NonNullable<typeof browserHost>) {
    if (!app.isReady()) await app.whenReady();
    this.connect(startExtensions(this, this.records, this.engineOptions));
  }

  connect(engine: EngineCalls | null) {
    this.engine = engine;
    if (!engine) {
      this.surfaces.clear();
      for (const key of [...this.panels.onDispose.keys()]) this.disposeSidePanel(key);
      this.changed(EMPTY_SNAPSHOT);
      return;
    }
    if (this.options.autoUpdate !== false) this.installer.startPeriodicChecks();
  }

  surfaceChanged(key: string, state: SurfaceState) {
    this.surfaces.set(key, state);
    for (const listener of [...this.surfaceListeners]) listener();
  }

  onSurfaceChange = (listener: () => void): (() => void) => {
    this.surfaceListeners.add(listener);
    return () => this.surfaceListeners.delete(listener);
  };

  surfaceState(key: string): SurfaceState | null {
    return this.surfaces.get(key) ?? null;
  }

  surfaceClosed(key: string) {
    this.surfaces.delete(key);
    this.run(null, (engine) => engine.closeSurface(key));
  }

  async ready(): Promise<void> {
    await this.starting;
    await this.engine?.ready();
  }

  private ask(request: PromptRequest): Promise<boolean> {
    return this.options.prompt?.(request) ?? Promise.resolve(false);
  }

  private notifyChanged() {
    this.active = null;
    this.infos = null;
    this.version++;
    for (const listener of [...this.listeners]) listener();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private require(id: string): StoredExtension {
    const record = this.records.get(id);
    if (!record) throw missing(id);
    return record;
  }

  private manifestOf(record: Pick<StoredExtension, "id" | "path">): Manifest | null {
    const stamp = fs.statSync(path.join(record.path, "manifest.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const known = this.manifests.get(record.path);
    if (known?.stamp === stamp) return known.manifest;
    let manifest: Manifest | null = null;
    try {
      manifest = asManifest(readManifestFile(record.path));
    } catch {}
    this.manifests.set(record.path, { stamp, manifest });
    return manifest;
  }

  private isLoaded(id: string): boolean {
    return this.snapshot.loaded.includes(id);
  }

  list(): ExtensionInfo[] {
    this.infos ??= this.records.list().map((record) => this.info(record));
    return this.infos;
  }

  get(id: string): ExtensionInfo | null {
    return this.list().find((info) => info.id === id) ?? null;
  }

  private info(record: StoredExtension): ExtensionInfo {
    const manifest = this.manifestOf(record);
    const required = manifest ? requiredPermissions(manifest) : { api: [], hosts: [] };
    const options = manifest ? optionsPage(manifest) : null;
    return {
      id: record.id,
      name: record.name,
      version: record.version,
      description: manifest?.description ?? "",
      source: record.source,
      path: record.path,
      enabled: record.enabled,
      loaded: this.isLoaded(record.id),
      disabledReason: record.disabledReason,
      onToolbar: record.onToolbar,
      icon: manifest ? extensionIcon({ path: record.path, manifest }, 48) : null,
      optionsUrl: options ? `chrome-extension://${record.id}/${options.replace(/^\//, "")}` : null,
      homepageUrl: manifest?.homepage_url ?? null,
      permissions: [...required.api, ...record.grantedPermissions],
      hosts: [...required.hosts, ...record.grantedOrigins],
      warnings: manifest ? permissionWarnings(grantedByInstall(manifest)) : [],
      loadError: this.snapshot.loadErrors[record.id] ?? null,
      errors: this.snapshot.errors[record.id] ?? [],
      collectErrors: record.collectErrors,
      userScripts: { requested: required.api.includes("userScripts"), allowed: record.allowUserScripts },
    };
  }

  install(target: string, options?: InstallOptions): Promise<InstallResult | null> {
    return this.installer.install(target, options);
  }

  async loadUnpacked(directory: string, { enabled = true }: { enabled?: boolean } = {}): Promise<InstallResult> {
    const dir = fs.realpathSync(path.resolve(directory));
    const manifest = readManifestFile(dir);
    checkManifest(manifest, path.join(dir, "manifest.json"), true);
    const id = extensionIdForDirectory(dir, manifest);
    const existing = this.records.get(id);
    const now = Date.now();
    const record: StoredExtension = {
      ...newRecord(id, dir, now),
      allowFileAccess: true,
      collectErrors: true,
      ...existing,
      path: dir,
      version: String(manifest.version),
      name: directoryDisplayName(dir, manifest),
      source: "unpacked",
      enabled,
      disabledReason: enabled ? null : "user",
      acceptedPermissions: grantedByInstall(asManifest(manifest)),
      updatedAt: now,
    };
    this.records.save(record);
    try {
      if (enabled) await this.engine?.load(id, existing ? "update" : "install", existing?.version ?? null);
      else await this.engine?.setEnabled(id, false);
    } catch (error) {
      if (!existing) await this.remove(id);
      else await this.installer.putBack(existing);
      throw error;
    }
    this.notifyChanged();
    return { id, name: this.records.get(id)?.name ?? record.name, version: record.version, enabled };
  }

  async setEnabled(id: string, enabled: boolean, options: { windowId?: WindowId | null } = {}): Promise<boolean> {
    const record = this.require(id);
    if (record.disabledReason === "permissions") return enabled ? this.installer.approve(id, options.windowId ?? null) : true;
    this.records.update(id, { enabled, disabledReason: enabled ? null : "user", updatedAt: Date.now() });
    this.notifyChanged();
    await this.engine?.setEnabled(id, enabled);
    return true;
  }

  async reload(id: string): Promise<void> {
    const { enabled, source, version } = this.require(id);
    if (enabled) await this.engine?.load(id, source === "unpacked" ? "update" : null, version);
  }

  async remove(id: string): Promise<void> {
    const record = this.require(id);
    await this.engine?.unload(id);
    this.records.remove(id);
    if (record.source !== "unpacked") fs.rmSync(record.path, { recursive: true, force: true });
    await this.engine?.removed(id);
    this.notifyChanged();
    if (record.uninstallUrl && this.engine) {
      await this.options.tabs?.create({ url: record.uninstallUrl, active: true, windowId: null, extensionId: id });
    }
  }

  update(id?: string): Promise<UpdateResult[]> {
    if (id !== undefined) this.require(id);
    return this.installer.update(id);
  }

  async refresh(): Promise<void> {
    await this.engine?.refresh();
    this.notifyChanged();
  }

  setOnToolbar(id: string, onToolbar: boolean) {
    this.require(id);
    this.records.update(id, { onToolbar });
    this.recordsChanged();
  }

  setShortcut(id: string, command: string, shortcut: string) {
    const record = this.require(id);
    if (shortcut && !parseChromeShortcut(shortcut)) throw new Error("Invalid shortcut");
    this.records.update(id, { shortcuts: { ...record.shortcuts, [command]: shortcut } });
    this.recordsChanged();
  }

  async setAllowUserScripts(id: string, allowed: boolean): Promise<void> {
    this.require(id);
    this.records.update(id, { allowUserScripts: allowed });
    this.recordsChanged();
    if (this.isLoaded(id)) await this.engine?.setUserScripts(id);
  }

  setCollectErrors(id: string, collect: boolean) {
    this.require(id);
    this.records.update(id, { collectErrors: collect });
    this.recordsChanged();
  }

  clearErrors(id: string) {
    this.run(id, (engine) => engine.clearErrors(id));
  }

  private recordsChanged() {
    this.run(null, (engine) => engine.records(this.records.list()));
    this.notifyChanged();
  }

  actions(tabId: TabId | null): ExtensionAction[] {
    const windowId = this.snapshot.tabs.find(([id]) => id === tabId)?.[1];
    const openPanel = this.snapshot.openPanels.find(([id]) => id === windowId)?.[1];
    const toolbar = new Map(this.list().map((info) => [info.id, info.onToolbar]));
    return Object.entries(this.snapshot.actions).map(([id, action]) => {
      const fields = action.tabs.find(([tab]) => tab === tabId)?.[1] ?? action.fields;
      const hasPanel = action.panelTabs.find(([tab]) => tab === tabId)?.[1] ?? action.panel;
      return {
        id,
        name: action.name,
        title: fields.title,
        icon: fields.icon,
        badge: fields.badgeText
          ? { text: fields.badgeText, background: fields.badgeBackground ?? DEFAULT_BADGE, color: fields.badgeColor ?? WHITE }
          : null,
        enabled: fields.enabled,
        onToolbar: toolbar.get(id) ?? true,
        hasPopup: fields.popup !== "",
        sidePanel: openPanel === id ? "open" : hasPanel ? "closed" : null,
        click: () => {
          if (tabId !== null) this.run(id, (engine) => engine.clickAction(id, tabId));
        },
        toggleSidePanel: () => {
          if (tabId !== null) this.run(id, (engine) => engine.toggleSidePanel(id, tabId));
        },
      };
    });
  }

  private async items(tabId: TabId, params: Electron.ContextMenuParams | null, extensionId: string | null): Promise<ExtensionMenuItem[]> {
    const found = (await this.engine?.menuItems(params, extensionId)) ?? [];
    const withClick = (item: MenuItemData): ExtensionMenuItem => ({
      ...item,
      children: item.children.map(withClick),
      click: () => this.run(item.extensionId, (engine) => engine.clickMenuItem(item.key, params, tabId)),
    });
    return found.map(withClick);
  }

  menuItems(tabId: TabId, params: Electron.ContextMenuParams): Promise<ExtensionMenuItem[]> {
    return this.items(tabId, params, null);
  }

  actionMenuItems(tabId: TabId, extensionId: string): Promise<ExtensionMenuItem[]> {
    return this.items(tabId, null, extensionId);
  }

  private activeCommands(): ActiveCommand[] {
    this.active ??= activeCommands(
      this.records.list().flatMap((record) => {
        const manifest = this.isLoaded(record.id) ? this.manifestOf(record) : null;
        return manifest ? [{ id: record.id, manifest, record }] : [];
      }),
      this.reserved,
    );
    return this.active;
  }

  commands(id: string): ExtensionCommand[] {
    const record = this.records.get(id);
    const manifest = record ? this.manifestOf(record) : null;
    if (!record || !manifest) return [];
    return listCommands({ id, manifest, record }, this.isLoaded(id) ? this.activeCommands() : null, this.reserved);
  }

  commandsOf(id: string): ExtensionCommand[] {
    const record = this.records.get(id);
    const manifest = record ? this.manifestOf(record) : null;
    if (!record || !manifest) return [];
    const active = this.activeCommands();
    return commandsFor(manifest, record).map((command) => {
      const live = active.find((entry) => entry.id === id && entry.name === command.name);
      return { ...command, shortcut: live ? chromeShortcutText(live.chord) : "" };
    });
  }

  handleKey(event: EngineKeyEvent, tabId: TabId | null): boolean {
    if (event.kind !== "press") return false;
    const pressed = chordFromEvent(event);
    const match = pressed && this.activeCommands().find((command) => sameChord(command.chord, pressed));
    if (!match) return false;
    this.run(match.id, (engine) => engine.runCommand(match.id, match.name, tabId));
    return true;
  }

  keywords(): OmniboxKeyword[] {
    return this.records.list().flatMap((record) => {
      const manifest = this.isLoaded(record.id) ? this.manifestOf(record) : null;
      const keyword = manifest?.omnibox?.keyword?.trim();
      return manifest && keyword
        ? [{ extensionId: record.id, keyword, name: record.name, icon: extensionIcon({ path: record.path, manifest }, 32) }]
        : [];
    });
  }

  startKeyword(keyword: OmniboxKeyword, onChange: () => void): OmniboxInput {
    return this.omniboxInputs.start(keyword, onChange);
  }

  newTabUrl(): string | null {
    const overrides = this.records.list().some((record) => this.isLoaded(record.id) && this.manifestOf(record)?.chrome_url_overrides?.newtab);
    return overrides ? NEW_TAB_URL : null;
  }

  addressOf(tabId: TabId): string | null {
    return this.snapshot.addresses.find(([id]) => id === tabId)?.[1] ?? null;
  }

  privacySetting(key: string): boolean | null {
    return Object.hasOwn(this.snapshot.privacy, key) ? this.snapshot.privacy[key] : null;
  }

  setPrivacyDefault(key: string, value: boolean) {
    this.run(null, (engine) => engine.privacyDefaultChanged(key, value));
  }

  changed(snapshot: Snapshot) {
    for (const id of this.snapshot.loaded) if (!snapshot.loaded.includes(id)) this.omniboxInputs.unloaded(id);
    this.snapshot = snapshot;
    this.notifyChanged();
  }

  updateRecord(id: string, change: Partial<StoredExtension>) {
    this.records.update(id, change);
    this.active = null;
    this.infos = null;
  }

  error(id: string, message: string) {
    this.options.onError?.(id, message);
  }

  private get tabs() {
    if (!this.options.tabs) throw unsupported("opening or changing tabs from extensions");
    return this.options.tabs;
  }

  private get windows() {
    if (!this.options.windows) throw unsupported("opening or changing windows from extensions");
    return this.options.windows;
  }

  private get ui() {
    if (!this.options.ui) throw unsupported("extension popups and side panels");
    return this.options.ui;
  }

  createTab: AppCalls["createTab"] = async (request) => this.tabs.create(request);
  closeTab: AppCalls["closeTab"] = async (id) => this.tabs.close(id);
  activateTab: AppCalls["activateTab"] = async (id) => this.tabs.activate(id);
  moveTab: AppCalls["moveTab"] = async (id, index) => this.tabs.move(id, index);
  createWindow: AppCalls["createWindow"] = async (request) => this.windows.create(request);
  closeWindow: AppCalls["closeWindow"] = async (id) => this.windows.close(id);
  focusWindow: AppCalls["focusWindow"] = async (id) => this.windows.focus(id);
  resizeWindow: AppCalls["resizeWindow"] = async (id, size) => this.windows.resize(id, size);
  openPopup: AppCalls["openPopup"] = async (page) => this.ui.openPopup(page);
  closePopup: AppCalls["closePopup"] = async (page) => this.options.ui?.closePopup(page);
  closeSidePanel: AppCalls["closeSidePanel"] = async (page) => this.options.ui?.closeSidePanel(page);

  async openSidePanel(page: ExtensionPage, focus: boolean) {
    const mounted = this.panels.onFocus.get(page.key);
    if (focus && !mounted) this.panels.focusRequested.add(page.key);
    this.ui.openSidePanel(page);
    if (focus) mounted?.();
  }

  disposeSidePanel(key: string) {
    this.panels.focusRequested.delete(key);
    this.panels.onDispose.get(key)?.();
  }

  notify({ key, button, ...notification }: NotificationData) {
    this.options.ui?.notify({
      ...notification,
      button: button === null ? null : { label: button, click: () => this.run(null, (engine) => engine.clickNotification(key)) },
    });
  }

  async prompt(request: Omit<PromptRequest, "version" | "source">): Promise<boolean> {
    const record = this.require(request.extensionId);
    return this.ask({ ...request, version: record.version, source: record.source });
  }

  async search(request: Parameters<AppCalls["search"]>[0]) {
    if (!this.options.search) throw unsupported("searching from extensions");
    this.options.search(request);
  }

  topSites() {
    return this.options.topSites?.() ?? [];
  }

  clearHistory(since: number) {
    this.options.clearHistory?.(since);
  }

  openUrl(url: string): string | null {
    return this.options.openUrl ? this.options.openUrl(url) : url;
  }

  privacyDefault(key: string): boolean | undefined {
    return this.options.privacyDefault?.(key);
  }

  omniboxDefault(id: string, description: string) {
    this.omniboxInputs.setDefault(id, description);
  }

  omniboxRows: AppCalls["omniboxRows"] = (id, requestId, rows) => this.omniboxInputs.rows(id, requestId, rows);

  beginInstall: AppCalls["beginInstall"] = (id, windowId) => this.installer.begin(id, windowId);

  completeInstall(id: string) {
    return this.installer.complete(id);
  }

  approve(id: string, windowId: WindowId | null): Promise<boolean> {
    return this.installer.approve(id, windowId);
  }

  removeExtension(id: string): Promise<void> {
    return this.remove(id);
  }
}

export const NEW_TAB_URL = "chrome://newtab/";

const created = new Set<string | undefined>();

export function createExtensions(options: ExtensionsOptions): Extensions {
  if (browserHost && created.has(options.partition)) throw new Error("createExtensions() can only be called once for each partition");
  created.add(options.partition);
  return new ExtensionController(options);
}

export function controllerOf(extensions: Extensions): ExtensionController {
  if (!(extensions instanceof ExtensionController)) throw new Error("extensions has to come from createExtensions()");
  return extensions;
}

export { ExtensionError };
