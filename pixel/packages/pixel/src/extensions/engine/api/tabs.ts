import { canonicalUrl } from "../../canonical-url";
import type { LoadedExtension } from "../loaded";
import { matchesGlob, matchesUrlPatternPath } from "../../glob";
import { PatternSet } from "../../manifest";
import type { Caller } from "../router";
import { NEW_TAB_URL } from "../../create";
import { WINDOW_ID_CURRENT } from "../service";
import type { ExtensionService } from "../service";
import type { TabRef } from "../window";

interface QueryInfo {
  active?: boolean;
  audible?: boolean;
  autoDiscardable?: boolean;
  currentWindow?: boolean;
  discarded?: boolean;
  frozen?: boolean;
  groupId?: number;
  highlighted?: boolean;
  index?: number;
  lastFocusedWindow?: boolean;
  muted?: boolean;
  pinned?: boolean;
  status?: "loading" | "complete" | "unloaded";
  title?: string;
  url?: string | string[];
  windowId?: number;
  windowType?: string;
}

const BLOCKED_SCHEMES = [
  "javascript:",
  "chrome:",
  "chrome-untrusted:",
  "devtools:",
  "file:",
  "view-source:",
  "data:",
];

const TRANSLATABLE_SCHEMES = new Set(["http", "https", "file", "data", "blob", "about", "chrome-extension"]);

function isTranslatableUrl(url: string): boolean {
  const parsed = canonicalUrl(url);
  if (!parsed || !TRANSLATABLE_SCHEMES.has(parsed.scheme)) return false;
  return !(parsed.scheme === "about" && parsed.pathname === "blank");
}

function webAccessibleTo(target: LoadedExtension, pathname: string, callerId: string): boolean {
  const entries = (target.manifest as { web_accessible_resources?: unknown }).web_accessible_resources;
  if (!Array.isArray(entries)) return false;
  const resource = decodeURIComponent(pathname);
  const matchesResource = (glob: unknown) => typeof glob === "string" && matchesUrlPatternPath(resource, `/${glob.replace(/^\/+/, "")}`);
  return entries.some((entry) => {
    if (typeof entry === "string") return matchesResource(entry);
    const { resources, extension_ids: ids } = entry as { resources?: unknown[]; extension_ids?: string[] };
    return (resources ?? []).some(matchesResource) && (ids?.includes("*") || ids?.includes(callerId) || false);
  });
}

function otherExtensionPage(service: ExtensionService, extension: LoadedExtension, url: string): boolean {
  const resolved = canonicalUrl(url);
  if (resolved?.scheme !== "chrome-extension" || resolved.host === extension.id) return false;
  const target = service.get(resolved.host);
  return !target || !webAccessibleTo(target, resolved.pathname, extension.id);
}

export async function extensionNavigableUrl(
  service: ExtensionService,
  extension: LoadedExtension,
  raw: string,
  { allowOtherExtensionPages = false } = {},
): Promise<string> {
  if (extension.manifest.manifest_version >= 3 && /^\s*javascript:/i.test(raw)) {
    // fixme: placeholder copy
    throw new Error("JavaScript URLs are not allowed in API based extension navigations. Use chrome.scripting.executeScript instead.");
  }
  const requested = canonicalUrl(raw, extension.baseUrl);
  // fixme: placeholder copy
  if (!requested) throw new Error(`Invalid url: "${raw}".`);
  if (requested.origin === "chrome://newtab" && service.newTabPage()) return NEW_TAB_URL;
  const allowed = await service.app.openUrl(requested.href);
  const parsed = allowed === null ? null : canonicalUrl(allowed);
  const refused =
    !parsed ||
    BLOCKED_SCHEMES.includes(`${parsed.scheme}:`) ||
    (!allowOtherExtensionPages && otherExtensionPage(service, extension, parsed.href));
  // fixme: placeholder copy
  if (refused) throw new Error(`Cannot navigate to ${raw}.`);
  return parsed.href;
}

export function installTabs(service: ExtensionService) {
  const { router } = service;

  const find = (tabId: unknown): TabRef => {
    // fixme: placeholder copy
    if (typeof tabId !== "number") throw new Error("Tab id must be an integer.");
    const ref = service.tabRef(tabId);
    // fixme: placeholder copy
    if (!ref) throw new Error(`No tab with id: ${tabId}.`);
    return ref;
  };

  const activeTabOf = (caller: Caller): TabRef => {
    const window = service.currentWindow(caller);
    const tab = window?.active;
    // fixme: placeholder copy
    if (!window || !tab ) throw new Error("No current tab.");
    return { window, tab };
  };

  const info = (extension: LoadedExtension, ref: TabRef) => service.tabInfo(extension, ref);

  const query = (caller: Caller, queryInfo: QueryInfo = {}) => {
    const extension = caller.extension;
    const current = service.currentWindow(caller);
    const lastFocused = service.lastFocusedWindow();
    const urls = queryInfo.url === undefined ? null : new PatternSet(Array.isArray(queryInfo.url) ? queryInfo.url : [queryInfo.url]);
    // fixme: placeholder copy
    if (urls && urls.size === 0) throw new Error(`Invalid url pattern '${queryInfo.url}'`);
    const windowId = queryInfo.windowId === WINDOW_ID_CURRENT ? current?.id : queryInfo.windowId;
    const results: chrome.tabs.Tab[] = [];
    for (const window of service.allWindows()) {
      if (windowId !== undefined && window.id !== windowId) continue;
      if (queryInfo.currentWindow !== undefined && (window === current) !== queryInfo.currentWindow) continue;
      if (queryInfo.lastFocusedWindow !== undefined && (window === lastFocused) !== queryInfo.lastFocusedWindow) continue;
      if (queryInfo.windowType !== undefined && queryInfo.windowType !== window.type) continue;
      for (const tab of window.all()) {
        const tabInfo = info(extension, { window, tab });
        if (queryInfo.active !== undefined && tabInfo.active !== queryInfo.active) continue;
        if (queryInfo.highlighted !== undefined && tabInfo.highlighted !== queryInfo.highlighted) continue;
        if (queryInfo.audible !== undefined && tabInfo.audible !== queryInfo.audible) continue;
        if (queryInfo.muted !== undefined && tabInfo.mutedInfo?.muted !== queryInfo.muted) continue;
        if (queryInfo.pinned !== undefined && tabInfo.pinned !== queryInfo.pinned) continue;
        if (queryInfo.discarded !== undefined && tabInfo.discarded !== queryInfo.discarded) continue;
        if (queryInfo.frozen === true) continue;
        if (queryInfo.autoDiscardable !== undefined && tabInfo.autoDiscardable !== queryInfo.autoDiscardable) continue;
        if (queryInfo.groupId !== undefined && queryInfo.groupId !== -1) continue;
        if (queryInfo.status !== undefined && tabInfo.status !== queryInfo.status) continue;
        if (queryInfo.index !== undefined && tabInfo.index !== queryInfo.index) continue;
        if (urls && (tabInfo.url === undefined || !urls.matches(tabInfo.url))) continue;
        if (queryInfo.title !== undefined && (tabInfo.title === undefined || !matchesGlob(tabInfo.title, queryInfo.title))) continue;
        results.push(tabInfo);
      }
    }
    return results;
  };

  router.handle("tabs.get", (caller, tabId) => info(caller.extension, find(tabId)));

  router.handle("tabs.getCurrent", (caller) => {
    if (caller.kind !== "frame") return undefined;
    const ref = service.tabRef(caller.contents.id);
    return ref ? info(caller.extension, ref) : undefined;
  });

  router.handle("tabs.query", (caller, queryInfo) => query(caller, (queryInfo ?? {}) as QueryInfo));

  router.handle("tabs.create", async (caller, properties) => {
    const props = (properties ?? {}) as chrome.tabs.CreateProperties;
    const window = service.resolveWindowId(caller, props.windowId);
    // fixme: placeholder copy
    if (!window) throw new Error(`No window with id: ${props.windowId}.`);
    const { extension } = caller;
    const url = props.url ? await extensionNavigableUrl(service, extension, props.url, { allowOtherExtensionPages: true }) : null;
    const blocked = url !== null && otherExtensionPage(service, extension, url);
    const opener = props.openerTabId !== undefined ? service.tabRef(props.openerTabId) : null;
    const ref = await service.openTab({
      window,
      url: blocked ? "about:blank" : url,
      active: props.active ?? props.selected ?? true,
      ...(props.index !== undefined ? { index: Math.max(0, Math.min(props.index, window.all().length)) } : {}),
      opener: opener?.window === window ? opener.tab : null,
      extensionId: extension.id,
    });
    return info(extension, ref);
  });

  router.handle("tabs.duplicate", async (caller, tabId) => {
    const { window, tab } = find(tabId);
    const url = service.replacedPage(tab.contentsId, tab.state.url) ?? tab.state.url;
    const index = window.all().indexOf(tab) + 1;
    return info(caller.extension, await service.openTab({ window, url, active: true, index, opener: tab, extensionId: caller.extension.id }));
  });

  router.handle("tabs.update", async (caller, first, second) => {
    const [tabId, properties] = typeof first === "number" ? [first, second] : [undefined, first];
    const ref = tabId === undefined ? activeTabOf(caller) : find(tabId);
    const props = (properties ?? {}) as chrome.tabs.UpdateProperties;
    if (props.url !== undefined) {
      service.navigate(ref.tab, await extensionNavigableUrl(service, caller.extension, props.url));
    }
    if (props.active || props.highlighted || props.selected) await service.activateTab(ref);
    if (props.muted !== undefined) ref.tab.host.setAudioMuted(props.muted);
    if (props.openerTabId !== undefined) {
      const opener = service.tabRef(props.openerTabId);
      // fixme: placeholder copy
      if (!opener || opener.window !== ref.window) throw new Error(`No tab with id: ${props.openerTabId}.`);
      ref.tab.openerId = opener.tab.id;
    }
    return info(caller.extension, ref);
  });

  router.handle("tabs.remove", async (_caller, tabIds) => {
    const refs = (Array.isArray(tabIds) ? tabIds : [tabIds]).map(find);
    await Promise.all(refs.map((ref) => service.closeTab(ref)));
  });

  router.handle("tabs.reload", (caller, first, second) => {
    const [tabId, props] = typeof first === "number" ? [first, second] : [undefined, first];
    const ref = tabId === undefined ? activeTabOf(caller) : find(tabId);
    const contents = service.contentsOf(ref.tab);
    if ((props as { bypassCache?: boolean } | undefined)?.bypassCache) contents?.reloadIgnoringCache();
    else contents?.reload();
  });

  router.handle("tabs.goBack", (caller, tabId) => {
    const ref = tabId === undefined ? activeTabOf(caller) : find(tabId);
    const history = service.contentsOf(ref.tab)?.navigationHistory;
    // fixme: placeholder copy
    if (!history?.canGoBack()) throw new Error("Cannot find a next page in history.");
    history.goBack();
  });

  router.handle("tabs.goForward", (caller, tabId) => {
    const ref = tabId === undefined ? activeTabOf(caller) : find(tabId);
    const history = service.contentsOf(ref.tab)?.navigationHistory;
    // fixme: placeholder copy
    if (!history?.canGoForward()) throw new Error("Cannot find a next page in history.");
    history.goForward();
  });

  router.handle("tabs.move", async (caller, tabIds, moveProperties) => {
    const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
    const props = (moveProperties ?? {}) as { index: number; windowId?: number };
    const moved: chrome.tabs.Tab[] = [];
    for (const [offset, id] of ids.entries()) {
      const ref = find(id);
      if (props.windowId !== undefined && props.windowId !== ref.window.id) {
        // fixme: placeholder copy
        throw new Error("Moving tabs between windows is not supported.");
      }
      await service.moveTab(ref, props.index === -1 ? -1 : props.index + offset);
      moved.push(info(caller.extension, ref));
    }
    return Array.isArray(tabIds) ? moved : moved[0];
  });

  const leastRecentlyUsed = (): TabRef => {
    const candidates = service.allTabs().filter(({ window, tab }) => {
      const extras = service.tabStates.peek(tab.contentsId);
      return window.active !== tab && !extras?.discarded;
    });
    const oldest = candidates.sort((a, b) => a.tab.lastAccessed - b.tab.lastAccessed)[0];
    // fixme: placeholder copy
    if (!oldest) throw new Error("Cannot find a tab to discard.");
    return oldest;
  };

  router.handle("tabs.discard", async (caller, tabId) => {
    const ref = tabId === undefined ? leastRecentlyUsed() : find(tabId);
    const extras = service.tabStates.get(ref.tab.contentsId);
    const active = ref.window.active === ref.tab;
    if (!extras.discarded) {
      if (!active) await ref.tab.host.cdp("Page.setWebLifecycleState", { state: "frozen" }).catch(() => {});
      extras.discarded = true;
      service.tabChanged(ref, { discarded: true });
    }
    const discarded = info(caller.extension, ref);
    if (active) service.reloadDiscarded(ref);
    return discarded;
  });

  router.handle("tabs.group", () => {
    // fixme: placeholder copy
    throw new Error("Tab groups are not supported.");
  });
  router.handle("tabs.ungroup", () => undefined);

  router.handle("tabs.highlight", async (caller, highlightInfo) => {
    const { windowId, tabs } = highlightInfo as { windowId?: number; tabs: number | number[] };
    const window = service.resolveWindowId(caller, windowId);
    // fixme: placeholder copy
    if (!window) throw new Error(`No window with id: ${windowId}.`);
    const index = Array.isArray(tabs) ? tabs[0] : tabs;
    const tab = window.all()[index];
    // fixme: placeholder copy
    if (!tab) throw new Error(`No tab at index: ${index}.`);
    await service.activateTab({ window, tab });
    return service.windowInfo(window, true, caller.extension);
  });

  router.handle("tabs.captureVisibleTab", async (caller, first, second) => {
    const [windowId, options] = typeof first === "number" || first === null ? [first, second] : [undefined, first];
    const window = service.resolveWindowId(caller, windowId ?? undefined);
    const tab = window?.active;
    // fixme: placeholder copy
    if (!window || !tab ) throw new Error("No active tab.");
    // fixme: placeholder copy
    if (!caller.extension.hasAllUrls) throw new Error("Either the '<all_urls>' or 'activeTab' permission is required.");
    const contents = service.contentsOf(tab);
    // fixme: placeholder copy
    if (!contents) throw new Error("No active tab.");
    const image = await contents.capturePage();
    const { format, quality } = (options ?? {}) as { format?: "jpeg" | "png"; quality?: number };
    if (format === "png") return image.toDataURL();
    const jpeg = image.toJPEG(Math.max(0, Math.min(100, quality ?? 92)));
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  });

  router.handle("tabs.getZoom", (caller, tabId) => {
    const ref = tabId === undefined ? activeTabOf(caller) : find(tabId);
    return service.contentsOf(ref.tab)?.getZoomFactor() ?? 1;
  });

  router.handle("tabs.setZoom", (caller, first, second) => {
    const [tabId, factor] = second === undefined ? [undefined, first] : [first, second];
    const ref = tabId === undefined ? activeTabOf(caller) : find(tabId);
    const contents = service.contentsOf(ref.tab);
    if (!contents) return;
    contents.setZoomFactor(typeof factor === "number" && factor > 0 ? factor : 1);
  });

  router.handle("tabs.getZoomSettings", (caller, tabId) => {
    if (tabId !== undefined) find(tabId);
    else activeTabOf(caller);
    return { mode: "automatic", scope: "per-origin", defaultZoomFactor: 1 };
  });

  router.handle("tabs.detectLanguage", async (caller, tabId) => {
    const ref = tabId === undefined ? activeTabOf(caller) : find(tabId);
    const contents = service.contentsOf(ref.tab);
    if (!contents) return "und";
    // fixme: placeholder copy
    if (!isTranslatableUrl(contents.getURL())) throw new Error("Language detection is not supported for this page.");
    const lang = await contents.mainFrame
      .executeJavaScript("document.documentElement.lang || ''", false)
      .catch(() => "");
    return typeof lang === "string" && lang ? lang.split("-")[0].toLowerCase() : "und";
  });
}
