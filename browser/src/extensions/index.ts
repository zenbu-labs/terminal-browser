import { randomUUID } from "node:crypto";

import { createExtensions } from "@zenbu-labs/pixel";
import type { Extensions, ExtensionsOptions, TabId, TabRequest, WindowId, WindowRequest } from "@zenbu-labs/pixel";
import { ConfigStore, SETTINGS, SETTINGS_FILE, SHORTCUTS_FILE, SUGGESTIONS_OFF, extensionState } from "shared";

import { browsingSession } from "../session/browsing-data";
import { recentUrlsAt } from "../session/recent-urls";
import type { SessionExtensions } from "../session/extensions";
import type { Tab } from "../session/tabs";
import { DOC_SCHEME, normalizeUrl, searchUrlFor } from "../url";
import { Importer } from "./import";

const TOP_SITES = 10;
const WINDOW_JOIN_MS = 20_000;

export class ExtensionScope {
  readonly extensions: Extensions;
  private readonly windows = new Map<string, SessionExtensions>();
  private readonly openedByExtensions = new Set<WindowId>();
  private readonly joining = new Map<string, (window: SessionExtensions | null) => void>();
  private lastFocused: SessionExtensions | null = null;
  private searchSuggestEnabled = configuredSearchSuggestions() !== SUGGESTIONS_OFF;

  constructor(
    readonly partition: string | null,
    options: Pick<ExtensionsOptions, "state" | "webStore" | "autoUpdate">,
    private readonly justImported: (extensionId: string) => boolean = () => false,
  ) {
    this.extensions = createExtensions({
      ...options,
      ...(partition === null ? {} : { partition }),
      prompt: (request) => this.windowFor(request.windowId)?.prompt(request) ?? Promise.resolve(false),
      tabs: {
        create: (request) => this.openTab(request),
        close: (id) => this.ownerOf(id).closeTab(id),
        activate: (id) => this.ownerOf(id).activateTab(id),
        move: (id, index) => this.ownerOf(id).moveTab(id, index),
      },
      windows: {
        create: (request) => this.openWindow(request),
        close: (id) => {
          const window = this.existing(id);
          if (window.closePopupWindow(id)) return;
          if (!this.openedByExtensions.has(id)) throw new Error("Extensions cannot close terminal-browser panes.");
          window.closeWindow();
        },
        focus: (id) => this.existing(id).focusWindow(id),
        resize: (id, size) => this.existing(id).resizePopupWindow(id, size),
      },
      ui: {
        openPopup: (popup) => this.existing(popup.windowId).openPopup(popup),
        closePopup: (popup) => this.windowFor(popup.windowId)?.closePopup(popup.key),
        openSidePanel: (panel) => this.existing(panel.windowId).openSidePanel(panel),
        closeSidePanel: (panel) => this.windowFor(panel.windowId)?.closeSidePanel(panel.key),
        notify: (notification) => this.windowFor(notification.windowId)?.notify(notification),
      },
      search: ({ text, tabId, windowId, newTab }) => {
        const url = searchUrlFor(configuredSearchEngine())(text);
        const window = tabId === null ? this.existing(windowId) : this.ownerOf(tabId);
        if (newTab) window.openTab(url, { active: true });
        else window.load(tabId, url);
      },
      topSites: () =>
        [...this.history().all()]
          .filter((entry) => /^https?:/.test(entry.url))
          .sort((a, b) => b.visits - a.visits || b.lastVisit - a.lastVisit)
          .slice(0, TOP_SITES)
          .map((entry) => ({ url: entry.url, title: entry.title || entry.url })),
      clearHistory: (since) => (since > 0 ? this.history().forgetSince(since) : this.history().clear()),
      openUrl: (url) => (url.startsWith(`${DOC_SCHEME}:`) ? null : /^chrome:/i.test(url) ? normalizeUrl(url, undefined, String) : url),
      privacyDefault: (key) => (key === "services.searchSuggestEnabled" ? configuredSearchSuggestions() !== SUGGESTIONS_OFF : undefined),
      nativeMessaging: nativeMessagingHosts(),
      systemNotifications: process.env.TERMINAL_BROWSER_NOTIFICATIONS !== "toast",
      onError: (id, message) => process.stderr.write(`extension ${id}: ${message}\n`),
    });
  }

  addWindow(window: SessionExtensions, token: string | null) {
    this.windows.set(window.id, window);
    const joined = token === null ? undefined : this.joining.get(token);
    if (joined) this.openedByExtensions.add(window.id);
    joined?.(window);
  }

  removeWindow(window: SessionExtensions) {
    this.windows.delete(window.id);
    this.openedByExtensions.delete(window.id);
    if (this.lastFocused === window) this.lastFocused = null;
  }

  windowFocused(window: SessionExtensions) {
    this.lastFocused = window;
  }

  syncSearchSuggestions(enabled: boolean) {
    if (enabled === this.searchSuggestEnabled) return;
    this.searchSuggestEnabled = enabled;
    this.extensions.setPrivacyDefault("services.searchSuggestEnabled", enabled);
  }

  tabOfContents(contentsId: number): { window: SessionExtensions; tab: Tab } | null {
    for (const window of this.windows.values()) {
      const tab = window.tabOfContents(contentsId);
      if (tab) return { window, tab };
    }
    return null;
  }

  private history() {
    return recentUrlsAt(browsingSession(this.partition).storagePath);
  }

  private windowFor(id: WindowId | null): SessionExtensions | null {
    if (id === null) return this.lastFocused ?? [...this.windows.values()].at(-1) ?? null;
    return this.windows.get(String(id)) ?? [...this.windows.values()].find((window) => window.hasPopupWindow(id)) ?? null;
  }

  private existing(id: WindowId | null): SessionExtensions {
    const window = this.windowFor(id);
    if (!window) throw new Error("No browser window is open.");
    return window;
  }

  private ownerOf(tabId: TabId): SessionExtensions {
    const window = [...this.windows.values()].find((entry) => entry.hasTab(tabId));
    if (!window) throw new Error("That tab is closed.");
    return window;
  }

  private openTab({ url, active, windowId, index, openerTabId, extensionId }: TabRequest): TabId {
    return this.existing(windowId).openTab(url, {
      active: active && !this.justImported(extensionId),
      index,
      openerTabId,
    });
  }

  private async openWindow(request: WindowRequest): Promise<WindowId> {
    const from = this.existing(request.openerWindowId);
    if (request.type === "popup") return from.openPopupWindow(request);
    const token = randomUUID();
    const joined = this.joinedWindow(token);
    const opened =
      this.partition === null && (await from.splitWindow({ url: request.url, token, focused: request.focused }).catch(() => false));
    if (!opened) {
      this.joining.get(token)?.(null);
      from.openTab(request.url, { active: request.focused });
      return from.id;
    }
    const window = await joined;
    if (!window) throw new Error("The new window did not open.");
    return window.id;
  }

  private joinedWindow(token: string): Promise<SessionExtensions | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), WINDOW_JOIN_MS);
      const finish = (window: SessionExtensions | null) => {
        clearTimeout(timer);
        this.joining.delete(token);
        resolve(window);
      };
      this.joining.set(token, finish);
    });
  }
}

let started: { scope: ExtensionScope; importer: Importer } | null = null;

export function startExtensions(): Extensions {
  const scope: ExtensionScope = new ExtensionScope(null, { state: extensionState, webStore: { name: "terminal-browser" } }, (id) =>
    extensionImporter().justImported(id),
  );
  started = { scope, importer: new Importer(scope.extensions) };
  return scope.extensions;
}

function running() {
  if (!started) throw new Error("extensions have not started");
  return started;
}

export function browserScope(): ExtensionScope {
  return running().scope;
}

export function browserExtensions(): Extensions {
  return browserScope().extensions;
}

export function extensionImporter(): Importer {
  return running().importer;
}

export function tabOfContents(contentsId: number): { window: SessionExtensions; tab: Tab } | null {
  return browserScope().tabOfContents(contentsId);
}

function nativeMessagingHosts() {
  const directories = process.env.TERMINAL_BROWSER_NATIVE_MESSAGING_HOSTS;
  return directories ? { directories: directories.split(":") } : true;
}

function configuredSearchEngine(): string {
  return (
    new ConfigStore({ settings: SETTINGS_FILE, shortcuts: SHORTCUTS_FILE }).load().settings?.["search.engine"] ??
    SETTINGS["search.engine"].default
  );
}

function configuredSearchSuggestions(): string {
  return (
    new ConfigStore({ settings: SETTINGS_FILE, shortcuts: SHORTCUTS_FILE }).load().settings?.["search.suggestions"] ??
    SETTINGS["search.suggestions"].default
  );
}
