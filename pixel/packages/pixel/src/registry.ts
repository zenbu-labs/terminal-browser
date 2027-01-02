import { createContext, useContext, useSyncExternalStore } from "react";

import type { EngineKeyEvent, LayoutSnapshot, PasteEvent, PixelRoot, PointerShape, TerminalColors } from "./react";
import { createStore } from "./react/devtools/store";
import type { Store } from "./react/devtools/store";
import type { SharedPage } from "./shared-page";
import type { Page } from "./web/page";
import { browserHost } from "./web/provider";
import type { PageHost } from "./web/host";
import type { PageInput } from "./web/input";
import type { TerminalTheme } from "./web/session";
import type { WindowId } from "./extensions/types";
import { memorySiteZoom } from "./web/zoom";
import type { SiteZoom } from "./web/zoom";

export interface ViewEntry {
  host: Page | null;
  handle: object | null;
  windowId: WindowId | null;
  devtoolsEnabled: boolean;
  externalDevtools: boolean;
  externalDevtoolsAction: ((action: "close" | "dock-bottom" | "dock-right") => void) | null;
  externalDevtoolsCursor: ((shape: PointerShape) => void) | null;
  toggleDevtools(): void;
  handleKey(event: EngineKeyEvent): boolean;
  release(): void;
}

export interface RegistryHooks {
  quit(entry: ViewEntry | null): void;
}

export class ViewRegistry {
  readonly views = new Set<ViewEntry>();
  readonly sharedPages = new Map<string, SharedPage>();
  focused: ViewEntry | null = null;
  readonly rectWatchers = new Set<() => number | undefined>();

  readonly layout: Store<LayoutSnapshot> = createStore<LayoutSnapshot>({
    rects: new Map(),
    stats: { frameMs: 0, fps: 0 },
    width: 0,
    height: 0,
    at: 0,
  });
  readonly colors: Store<TerminalColors>;
  pageZoom = 1;
  readonly focusedWindow: Store<WindowId | null> = createStore<WindowId | null>(null);
  private windowId: WindowId | null = null;
  private terminalFocused = true;
  private readonly siteZooms = new Map<string, SiteZoom>();

  constructor(
    readonly root: PixelRoot,
    readonly displayScale: number,
    private readonly noSuper: boolean,
    private readonly hooks: RegistryHooks,
  ) {
    this.colors = createStore<TerminalColors>(root.info.colors);
  }

  register(entry: ViewEntry) {
    this.views.add(entry);
    if (this.windowId === null) this.useWindow(entry.windowId);
  }

  private useWindow(id: WindowId | null) {
    this.windowId = id;
    this.focusedWindow.set(this.terminalFocused ? id : null);
  }

  unregister(entry: ViewEntry) {
    this.views.delete(entry);
    if (this.focused === entry) this.focused = null;
    const windows = [...this.views].map((view) => view.windowId).filter((id) => id !== null);
    if (this.windowId !== null && !windows.includes(this.windowId)) this.useWindow(windows.at(-1) ?? null);
  }

  *localHosts(): Iterable<PageHost> {
    if (!browserHost) return;
    for (const host of this.hosts()) if (host instanceof browserHost.PageHost) yield host;
  }

  *hosts(): Iterable<Page> {
    for (const view of this.views) if (view.host) yield view.host;
  }

  // for views without their own SiteZoom: kept in memory, one per partition, as Chromium keeps zoom
  siteZoom(partition: string): SiteZoom {
    let zoom = this.siteZooms.get(partition);
    if (!zoom) {
      zoom = memorySiteZoom();
      this.siteZooms.set(partition, zoom);
    }
    return zoom;
  }

  refreshZoom() {
    for (const host of this.hosts()) host.refreshZoom();
  }

  focus(entry: ViewEntry, target: "page" | "devtools" | "popup" = "page") {
    if (this.focused !== entry) {
      this.setActive(this.focused, false);
      this.focused = entry;
    }
    if (entry.windowId !== null && entry.windowId !== this.windowId) this.useWindow(entry.windowId);
    const host = entry.host;
    if (!host) return;
    if (target === "devtools") host.focusDevtools();
    else if (target === "page") host.focusContent();
  }

  blur(entry: ViewEntry) {
    if (this.focused !== entry) return;
    this.setActive(entry, false);
    this.focused = null;
  }

  private setActive(entry: ViewEntry | null, active: boolean) {
    entry?.host?.setActive(active);
  }

  quit(entry: ViewEntry | null) {
    this.hooks.quit(entry);
  }

  watchedRects(): number[] {
    const ids: number[] = [];
    for (const watcher of this.rectWatchers) {
      const id = watcher();
      if (id != null) ids.push(id);
    }
    return ids;
  }

  queryLayout() {
    this.root.queryLayout(this.watchedRects());
  }

  measureBeforePaint(done: () => void) {
    this.root.measureBeforePaint(done);
  }

  background(): string {
    const bg = this.root.info.colors.background ?? [30, 32, 38, 255];
    return `#${bg.slice(0, 3).map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  }

  theme(): TerminalTheme | null {
    const colors = this.root.info.colors;
    if (!colors.background || !colors.foreground) return null;
    const rgb = (channelled: number[] | null) =>
      channelled ? [channelled[0], channelled[1], channelled[2]] : null;
    return {
      background: rgb(colors.background) as number[],
      foreground: rgb(colors.foreground) as number[],
      ansi: Array.from({ length: 16 }, (_, at) => rgb(colors.palette[at] ?? null)),
    };
  }

  handleKey(event: EngineKeyEvent) {
    const view = this.focused;
    if (!view) return;
    if (view.handleKey(event)) return;
    const host = view.host;
    if (!host) return;
    if (host.popup) {
      if (event.kind !== "release" && event.key === "escape") {
        host.popup.close();
        return;
      }
      this.clipboardKeys(event, host.popup.input);
      host.popup.input.key(event);
      return;
    }
    if (event.kind !== "release" && view.devtoolsEnabled && this.isDevtoolsKey(event)) {
      view.toggleDevtools();
      return;
    }
    if (host.devtoolsFocused && host.devtools) {
      this.clipboardKeys(event, host.devtools.input);
      host.devtools.input.key(event);
      return;
    }
    this.clipboardKeys(event, host);
    host.key(event);
  }

  handlePaste(event: PasteEvent) {
    const host = this.focused?.host;
    if (!host) return;
    if (host.popup) host.popup.input.pasteEvent(event);
    else if (host.devtoolsFocused && host.devtools) host.devtools.input.pasteEvent(event);
    else host.pasteEvent(event);
  }

  handleTerminalFocus(focused: boolean) {
    this.setActive(this.focused, focused);
    this.terminalFocused = focused;
    this.useWindow(this.windowId);
  }

  private clipboardKeys(
    event: EngineKeyEvent,
    target: { selectionText(): Promise<string> } | PageInput,
  ) {
    if (event.kind !== "press") return;
    if (this.clipboardHeld(event) && event.key === "v") this.root.requestClipboardImage();
    if (this.clipboardHeld(event) && (event.key === "c" || event.key === "x")) this.copyFrom(target);
  }

  copySelection(entry: ViewEntry) {
    const host = entry.host;
    if (!host) return;
    if (host.popup) this.copyFrom(host.popup.input);
    else if (host.devtoolsFocused && host.devtools) this.copyFrom(host.devtools.input);
    else this.copyFrom(host);
  }

  private copyFrom(target: { selectionText(): Promise<string> }) {
    void target.selectionText().then((text) => {
      if (text) this.root.setClipboard(text);
    });
  }

  private cmdHeld(event: EngineKeyEvent): boolean {
    return event.mods.super || (this.noSuper && event.mods.alt);
  }

  private clipboardHeld(event: EngineKeyEvent): boolean {
    if (this.cmdHeld(event)) return true;
    return (
      process.platform === "linux" && event.mods.ctrl && !event.mods.shift && !event.mods.alt
    );
  }

  private isDevtoolsKey(event: EngineKeyEvent): boolean {
    const { key, mods } = event;
    if (key === "f12" && !mods.super && !mods.ctrl && !mods.alt && !mods.shift) return true;
    if (key === "i" && mods.ctrl && mods.shift && !mods.alt && !mods.super) return true;
    if (process.platform === "darwin" && key === "i" && this.cmdHeld(event) && mods.alt) return true;
    return false;
  }
}

export const RootContext = createContext<ViewRegistry | null>(null);

const alwaysVisible = () => true;
const noVisibilityChanges = () => () => {};

export function useTerminalVisible(): boolean {
  const root = useContext(RootContext)?.root;
  return useSyncExternalStore(root?.onVisibleChange ?? noVisibilityChanges, root?.visible ?? alwaysVisible);
}

const neverSupported = () => false;
const noStatusSupportedChanges = () => () => {};

export function useStatusSupported(): boolean {
  const root = useContext(RootContext)?.root;
  return useSyncExternalStore(root?.onStatusSupportedChange ?? noStatusSupportedChanges, root?.statusSupported ?? neverSupported);
}

export function useRegistryColors(registry: ViewRegistry): TerminalColors {
  return useSyncExternalStore(registry.colors.subscribe, registry.colors.get, registry.colors.get);
}

export const handleEntries = new WeakMap<object, ViewEntry>();
