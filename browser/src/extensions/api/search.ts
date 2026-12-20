import { ConfigStore, SETTINGS, SETTINGS_FILE, SHORTCUTS_FILE } from "shared";

import { searchUrlFor } from "../../url";
import type { ExtensionService } from "../service";
import type { Tab } from "../../session/tabs";

export function configuredSearchEngine(): string {
  return (
    new ConfigStore({ settings: SETTINGS_FILE, shortcuts: SHORTCUTS_FILE }).load().settings?.["search.engine"] ??
    SETTINGS["search.engine"].default
  );
}

export function installSearch(service: ExtensionService) {
  const load = (tab: Tab, url: string) => {
    if (tab.contentsId !== null) service.tabStates.get(tab.contentsId).navigatingFromExtension = true;
    void service.contentsOf(tab)?.loadURL(url).catch(() => {});
  };

  service.router.handle(
    "search.query",
    async (caller, queryInfo) => {
      const { text, disposition, tabId } = (queryInfo ?? {}) as chrome.search.QueryInfo;
      // fixme: placeholder copy
      if (typeof text !== "string" || !text) throw new Error("Text must not be empty.");
      // fixme: placeholder copy
      if (disposition !== undefined && tabId !== undefined) throw new Error("Cannot set both 'disposition' and 'tabId'.");
      const url = searchUrlFor(configuredSearchEngine())(text);
      if (tabId !== undefined) {
        const ref = service.tabRef(tabId);
        // fixme: placeholder copy
        if (!ref) throw new Error(`No tab with id: ${tabId}.`);
        load(ref.tab, url);
        return;
      }
      const window = service.currentWindow(caller);
      // fixme: placeholder copy
      if (!window) throw new Error("No current window.");
      const active = window.host.tabs.active;
      if ((disposition ?? "CURRENT_TAB") === "CURRENT_TAB" && active) {
        load(active, url);
        return;
      }
      window.host.tabs.create(url, true);
    },
    { permission: "search" },
  );
}
