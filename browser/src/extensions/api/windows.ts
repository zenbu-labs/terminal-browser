import type { Caller } from "../router";
import { WINDOW_ID_CURRENT } from "../service";
import type { ExtensionService } from "../service";

interface GetInfo {
  populate?: boolean;
  windowTypes?: string[];
}

export function installWindows(service: ExtensionService) {
  const { router } = service;

  const describe = (caller: Caller, windowId: number, getInfo: GetInfo | undefined) => {
    const window = service.window(windowId);
    // fixme: placeholder copy
    if (!window) throw new Error(`No window with id: ${windowId}.`);
    return service.windowInfo(window, getInfo?.populate ?? false, caller.extension);
  };

  router.handle("windows.get", (caller, windowId, getInfo) => {
    const id = windowId === WINDOW_ID_CURRENT ? service.currentWindow(caller)?.id : windowId;
    // fixme: placeholder copy
    if (typeof id !== "number") throw new Error(`No window with id: ${windowId}.`);
    return describe(caller, id, getInfo as GetInfo);
  });

  router.handle("windows.getCurrent", (caller, getInfo) => {
    const window = service.currentWindow(caller);
    // fixme: placeholder copy
    if (!window) throw new Error("No current window.");
    return describe(caller, window.id, getInfo as GetInfo);
  });

  router.handle("windows.getLastFocused", (caller, getInfo) => {
    const window = service.lastFocusedWindow();
    // fixme: placeholder copy
    if (!window) throw new Error("No last-focused window.");
    return describe(caller, window.id, getInfo as GetInfo);
  });

  router.handle("windows.getAll", (caller, getInfo) => {
    const info = (getInfo ?? {}) as GetInfo;
    if (info.windowTypes && !info.windowTypes.includes("normal")) return [];
    return service.allWindows().map((window) => service.windowInfo(window, info.populate ?? false, caller.extension));
  });

  // The preload routes window.close() in extension pages here, since Chromium won't close a page it didn't open by script.
  router.handle("windows.closeSelf", (caller) => {
    if (caller.kind !== "frame") return;
    const contentsId = caller.contents.id;
    const surface = service.surface(contentsId);
    if (surface?.kind === "action-popup") {
      surface.window.host.closeActionPopup(surface.extensionId);
      return;
    }
    const ref = service.tabRef(contentsId);
    if (ref && caller.frame === caller.contents.mainFrame) ref.window.host.closeTab(ref.tab.id);
  });
}
