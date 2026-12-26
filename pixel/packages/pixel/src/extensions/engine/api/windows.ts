import type { Caller } from "../router";
import { WINDOW_ID_CURRENT } from "../service";
import type { ExtensionService } from "../service";
import type { ExtensionWindow } from "../window";
import { extensionNavigableUrl } from "./tabs";

interface GetInfo {
  populate?: boolean;
  windowTypes?: string[];
}

function noWindow(id: unknown): Error {
  // fixme: placeholder copy
  return new Error(`No window with id: ${id}.`);
}

function pixels(value: number | undefined): number | undefined {
  return typeof value === "number" && value > 0 ? Math.round(value) : undefined;
}

export function installWindows(service: ExtensionService) {
  const { router } = service;

  const find = (id: unknown): ExtensionWindow => {
    const window = typeof id === "number" ? service.window(id) : null;
    if (!window) throw noWindow(id);
    return window;
  };

  const describe = (caller: Caller, window: ExtensionWindow, value: unknown) => {
    const { populate = false, windowTypes } = (value ?? {}) as GetInfo;
    if (windowTypes && !windowTypes.includes(window.type)) throw noWindow(window.id);
    return service.windowInfo(window, populate, caller.extension);
  };

  router.handle("windows.get", (caller, windowId, getInfo) =>
    describe(caller, find(windowId === WINDOW_ID_CURRENT ? service.currentWindow(caller)?.id : windowId), getInfo),
  );

  router.handle("windows.getCurrent", (caller, getInfo) => {
    const window = service.currentWindow(caller);
    // fixme: placeholder copy
    if (!window) throw new Error("No current window.");
    return describe(caller, window, getInfo);
  });

  router.handle("windows.getLastFocused", (caller, getInfo) => {
    const window = service.lastFocusedWindow();
    // fixme: placeholder copy
    if (!window) throw new Error("No last-focused window.");
    return describe(caller, window, getInfo);
  });

  router.handle("windows.getAll", (caller, getInfo) => {
    const { populate = false, windowTypes = ["normal", "popup"] } = (getInfo ?? {}) as GetInfo;
    return service
      .allWindows()
      .filter((window) => windowTypes.includes(window.type))
      .map((window) => service.windowInfo(window, populate, caller.extension));
  });

  router.handle("windows.create", async (caller, createData) => {
    const { extension } = caller;
    const data = (createData ?? {}) as chrome.windows.CreateData;
    // fixme: placeholder copy
    if (data.tabId !== undefined) throw new Error("Moving tabs between windows is not supported.");
    const requested = Array.isArray(data.url) ? data.url : data.url ? [data.url] : [];
    const urls = await Promise.all(requested.map((url) => extensionNavigableUrl(service, extension, url)));
    const popup = data.type === "popup" || data.type === "panel";
    const window = await service.openWindow({
      type: popup ? "popup" : "normal",
      url: urls[0] ?? (popup ? "about:blank" : null),
      focused: data.focused !== false,
      width: pixels(data.width),
      height: pixels(data.height),
      opener: service.lastFocusedWindow(),
      extension,
    });
    if (!popup) for (const url of urls.slice(1)) await service.openTab({ window, url, active: false, extensionId: extension.id });
    return service.windowInfo(window, true, extension);
  });

  router.handle("windows.update", async (caller, windowId, updateInfo) => {
    const window = find(windowId);
    const info = (updateInfo ?? {}) as chrome.windows.UpdateInfo;
    const size = { width: pixels(info.width), height: pixels(info.height) };
    if (window.type === "popup" && (size.width || size.height)) await service.app.resizeWindow(window.key, size);
    if (info.focused) await service.app.focusWindow(window.key);
    return service.windowInfo(window, false, caller.extension);
  });

  router.handle("windows.remove", async (_caller, windowId) => {
    await service.app.closeWindow(find(windowId).key);
  });

  router.handle("windows.closeSelf", async (caller) => {
    if (caller.kind !== "frame") return;
    const surface = service.surface(caller.contents.id);
    if (surface?.page.kind === "popup") service.closePopup(surface.window);
    else if (surface) service.sidePanels.closeSelf(caller.contents);
    const ref = service.tabRef(caller.contents.id);
    if (ref && caller.frame === caller.contents.mainFrame) await service.closeTab(ref);
  });
}
