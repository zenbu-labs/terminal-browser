import type { WebContents } from "electron";

import type { LoadedExtension } from "./loaded";
import type { ExtensionService } from "./service";
import type { ExtensionWindow } from "./window";

export interface PopupWindowEntry {
  id: number;
  owner: ExtensionWindow;
  extensionId: string;
  contents: WebContents;
  tabId: number;
  url: string;
}

// Popup windows from windows.create: floating cards drawn by the pane that was
// focused when they opened. Each is its own window with a single tab.
export class PopupWindowStore {
  private readonly entries = new Map<number, PopupWindowEntry>();
  private readonly focused = new Map<number, number>();

  constructor(private readonly service: ExtensionService) {
    service.onUnload((id) => {
      for (const entry of [...this.entries.values()]) {
        if (entry.extensionId === id) entry.owner.host.closePopupWindow(entry.id);
      }
    });
  }

  register(entry: PopupWindowEntry) {
    this.entries.set(entry.id, entry);
    entry.contents.once("destroyed", () => this.remove(entry.id));
  }

  remove(id: number) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    if (this.focused.get(entry.owner.id) === id) this.focused.delete(entry.owner.id);
    this.service.broadcast("tabs.onRemoved", () => [entry.tabId, { windowId: id, isWindowClosing: true }]);
    this.service.broadcast("windows.onRemoved", () => [id]);
  }

  get(id: number): PopupWindowEntry | null {
    return this.entries.get(id) ?? null;
  }

  forContents(contentsId: number): PopupWindowEntry | null {
    for (const entry of this.entries.values()) if (entry.contents.id === contentsId) return entry;
    return null;
  }

  all(): PopupWindowEntry[] {
    return [...this.entries.values()];
  }

  // The popup window focused inside `window`, or undefined when the pane's own page has focus.
  focusedIn(window: ExtensionWindow): number | undefined {
    return this.focused.get(window.id);
  }

  setFocused(window: ExtensionWindow, popupId: number | null): boolean {
    if ((this.focused.get(window.id) ?? null) === popupId) return false;
    if (popupId === null) this.focused.delete(window.id);
    else this.focused.set(window.id, popupId);
    return true;
  }

  windowRemoved(window: ExtensionWindow) {
    this.focused.delete(window.id);
    for (const entry of [...this.entries.values()]) {
      if (entry.owner === window) this.remove(entry.id);
    }
  }

  boundsChanged(id: number) {
    const entry = this.entries.get(id);
    if (entry) this.service.broadcast("windows.onBoundsChanged", () => [this.windowInfo(entry, false)]);
  }

  windowInfo(entry: PopupWindowEntry, populate: boolean, extension?: LoadedExtension): chrome.windows.Window {
    const bounds = entry.owner.host.popupWindowBounds(entry.id);
    const info: chrome.windows.Window = {
      id: entry.id,
      focused: this.focused.get(entry.owner.id) === entry.id && this.service.isLastFocused(entry.owner) && entry.owner.host.focused(),
      top: 0,
      left: 0,
      width: bounds?.width ?? 0,
      height: bounds?.height ?? 0,
      incognito: false,
      type: "popup",
      state: "normal",
      alwaysOnTop: false,
    };
    if (populate && extension) info.tabs = [this.tabInfo(extension, entry)];
    return info;
  }

  tabInfo(extension: LoadedExtension, entry: PopupWindowEntry): chrome.tabs.Tab {
    const contents = entry.contents;
    const destroyed = contents.isDestroyed();
    const url = destroyed ? "" : contents.getURL();
    const pending = !url || (!destroyed && contents.isLoading() && url !== entry.url);
    return this.service.scrubTab(extension, {
      ...(pending ? { pendingUrl: entry.url } : {}),
      id: entry.tabId,
      index: 0,
      windowId: entry.id,
      active: true,
      highlighted: true,
      selected: true,
      pinned: false,
      discarded: false,
      autoDiscardable: true,
      frozen: false,
      groupId: -1,
      splitViewId: -1,
      incognito: false,
      status: !destroyed && contents.isLoading() ? "loading" : "complete",
      url,
      title: destroyed ? "" : contents.getTitle(),
    } as chrome.tabs.Tab);
  }
}
