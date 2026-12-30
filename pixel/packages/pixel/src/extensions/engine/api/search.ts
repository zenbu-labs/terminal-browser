import type { ExtensionService } from "../service";

export function installSearch(service: ExtensionService) {
  service.router.handle(
    "search.query",
    async (caller, queryInfo) => {
      const { text, disposition, tabId } = (queryInfo ?? {}) as chrome.search.QueryInfo;
      if (typeof text !== "string" || !text) throw new Error("Text must not be empty.");
      if (disposition !== undefined && tabId !== undefined) throw new Error("Cannot set both 'disposition' and 'tabId'.");
      const ref = tabId === undefined ? null : service.tabRef(tabId);
      if (tabId !== undefined && !ref) throw new Error(`No tab with id: ${tabId}.`);
      const window = ref?.window ?? service.currentWindow(caller);
      if (!window) throw new Error("No current window.");
      const newTab = !ref && ((disposition ?? "CURRENT_TAB") !== "CURRENT_TAB" || !window.active);
      const tab = newTab ? null : (ref?.tab ?? window.active);
      if (tab) service.tabStates.get(tab.contentsId).navigatingFromExtension = true;
      await service.app.search({ text, tabId: tab?.id ?? null, windowId: window.key, newTab });
    },
    { permission: "search" },
  );
}
