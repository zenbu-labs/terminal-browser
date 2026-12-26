import { randomUUID } from "node:crypto";

import { session as electronSession } from "electron";
import { createExtensions } from "@zenbu-labs/pixel";
import type { Extensions, TabId, TabRequest, WindowId, WindowRequest } from "@zenbu-labs/pixel";
import { ConfigStore, SETTINGS, SETTINGS_FILE, SHORTCUTS_FILE, extensionState } from "shared";

import { recentUrlsAt } from "../session/recent-urls";
import type { SessionExtensions } from "../session/extensions";
import type { Tab } from "../session/tabs";
import { DOC_SCHEME, normalizeUrl, searchUrlFor } from "../url";
import { Importer } from "./import";

const TOP_SITES = 10;
const WINDOW_JOIN_MS = 20_000;

const windows = new Map<string, SessionExtensions>();
const openedByExtensions = new Set<WindowId>();
const joining = new Map<string, (window: SessionExtensions | null) => void>();
let lastFocused: SessionExtensions | null = null;
let started: { extensions: Extensions; importer: Importer } | null = null;

export function startExtensions(): Extensions {
  const extensions = createExtensions({
    state: extensionState,
    prompt: (request) => windowFor(request.windowId)?.prompt(request) ?? Promise.resolve(false),
    tabs: {
      create: openTab,
      close: (id) => ownerOf(id).closeTab(id),
      activate: (id) => ownerOf(id).activateTab(id),
      move: (id, index) => ownerOf(id).moveTab(id, index),
    },
    windows: {
      create: openWindow,
      close(id) {
        const window = existing(id);
        if (window.closePopupWindow(id)) return;
        // fixme: placeholder copy
        if (!openedByExtensions.has(id)) throw new Error("Extensions cannot close terminal-browser panes.");
        window.closeWindow();
      },
      focus: (id) => existing(id).focusWindow(id),
      resize: (id, size) => existing(id).resizePopupWindow(id, size),
    },
    ui: {
      openPopup: (popup) => existing(popup.windowId).openPopup(popup),
      closePopup: (popup) => windowFor(popup.windowId)?.closePopup(popup.key),
      openSidePanel: (panel) => existing(panel.windowId).openSidePanel(panel),
      closeSidePanel: (panel) => windowFor(panel.windowId)?.closeSidePanel(panel.key),
      notify: (notification) => windowFor(notification.windowId)?.notify(notification),
    },
    search({ text, tabId, windowId, newTab }) {
      const url = searchUrlFor(configuredSearchEngine())(text);
      const window = tabId === null ? existing(windowId) : ownerOf(tabId);
      if (newTab) window.openTab(url, { active: true });
      else window.load(tabId, url);
    },
    topSites: () =>
      [...history().all()]
        .filter((entry) => /^https?:/.test(entry.url))
        .sort((a, b) => b.visits - a.visits || b.lastVisit - a.lastVisit)
        .slice(0, TOP_SITES)
        .map((entry) => ({ url: entry.url, title: entry.title || entry.url })),
    clearHistory: (since) => (since > 0 ? history().forgetSince(since) : history().clear()),
    openUrl: (url) => (url.startsWith(`${DOC_SCHEME}:`) ? null : /^chrome:/i.test(url) ? normalizeUrl(url, undefined, String) : url),
    webStore: { name: "terminal-browser" },
    nativeMessaging: nativeMessagingHosts(),
    systemNotifications: process.env.TERMINAL_BROWSER_NOTIFICATIONS !== "toast",
    onError: (id, message) => process.stderr.write(`extension ${id}: ${message}\n`),
  });
  started = { extensions, importer: new Importer(extensions) };
  return extensions;
}

function running() {
  // fixme: placeholder copy
  if (!started) throw new Error("extensions have not started");
  return started;
}

export function browserExtensions(): Extensions {
  return running().extensions;
}

export function extensionImporter(): Importer {
  return running().importer;
}

function nativeMessagingHosts() {
  const directories = process.env.TERMINAL_BROWSER_NATIVE_MESSAGING_HOSTS;
  return directories ? { directories: directories.split(":") } : true;
}

function history() {
  return recentUrlsAt(electronSession.defaultSession.storagePath);
}

function configuredSearchEngine(): string {
  return (
    new ConfigStore({ settings: SETTINGS_FILE, shortcuts: SHORTCUTS_FILE }).load().settings?.["search.engine"] ??
    SETTINGS["search.engine"].default
  );
}

export function addWindow(window: SessionExtensions, token: string | null) {
  windows.set(window.id, window);
  const joined = token === null ? undefined : joining.get(token);
  if (joined) openedByExtensions.add(window.id);
  joined?.(window);
}

export function removeWindow(window: SessionExtensions) {
  windows.delete(window.id);
  openedByExtensions.delete(window.id);
  if (lastFocused === window) lastFocused = null;
}

export function windowFocused(window: SessionExtensions) {
  lastFocused = window;
}

export function tabOfContents(contentsId: number): { window: SessionExtensions; tab: Tab } | null {
  for (const window of windows.values()) {
    const tab = window.tabOfContents(contentsId);
    if (tab) return { window, tab };
  }
  return null;
}

function windowFor(id: WindowId | null): SessionExtensions | null {
  if (id === null) return lastFocused ?? [...windows.values()].at(-1) ?? null;
  return windows.get(String(id)) ?? [...windows.values()].find((window) => window.hasPopupWindow(id)) ?? null;
}

function existing(id: WindowId | null): SessionExtensions {
  const window = windowFor(id);
  // fixme: placeholder copy
  if (!window) throw new Error("No browser window is open.");
  return window;
}

function ownerOf(tabId: TabId): SessionExtensions {
  const window = [...windows.values()].find((entry) => entry.hasTab(tabId));
  // fixme: placeholder copy
  if (!window) throw new Error("That tab is closed.");
  return window;
}

function openTab({ url, active, windowId, index, openerTabId, extensionId }: TabRequest): TabId {
  return existing(windowId).openTab(url, {
    active: active && !running().importer.justImported(extensionId),
    index,
    openerTabId,
  });
}

async function openWindow(request: WindowRequest): Promise<WindowId> {
  const from = existing(request.openerWindowId);
  if (request.type === "popup") return from.openPopupWindow(request);
  const token = randomUUID();
  const joined = joinedWindow(token);
  const opened = await from.splitWindow({ url: request.url, token, focused: request.focused }).catch(() => false);
  if (!opened) {
    joining.get(token)?.(null);
    from.openTab(request.url, { active: request.focused });
    return from.id;
  }
  const window = await joined;
  // fixme: placeholder copy
  if (!window) throw new Error("The new window did not open.");
  return window.id;
}

function joinedWindow(token: string): Promise<SessionExtensions | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(null), WINDOW_JOIN_MS);
    const finish = (window: SessionExtensions | null) => {
      clearTimeout(timer);
      joining.delete(token);
      resolve(window);
    };
    joining.set(token, finish);
  });
}
