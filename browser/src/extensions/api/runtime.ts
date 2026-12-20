import { optionsPage } from "../manifest";
import type { ExtensionService } from "../service";

export function installRuntime(service: ExtensionService) {
  const { router } = service;

  router.handle("runtime.openOptionsPage", (caller) => {
    const page = optionsPage(caller.extension.manifest);
    const url = page ? caller.extension.url(page) : null;
    const window = service.currentWindow(caller);
    // fixme: placeholder copy
    if (!url || !window) throw new Error("Could not create an options page.");
    const strip = (value: string) => value.replace(/#.*$/, "");
    const open = window.host.tabs.all().find((tab) => strip(tab.state.url || tab.url) === strip(url));
    if (open) window.host.tabs.activate(open.id);
    else window.host.tabs.create(url, true);
    window.host.activate();
  });

  router.handle("runtime.setUninstallURL", (caller, url) => {
    const value = String(url ?? "");
    // fixme: placeholder copy
    if (value && !/^https?:$/.test(safeProtocol(value))) throw new Error(`Invalid URL: "${value}".`);
    service.manager.setUninstallUrl(caller.extension.id, value);
  });

  router.handle("runtime.requestUpdateCheck", () => ({ status: "no_update" }));

  router.handle("extension.isAllowedFileSchemeAccess", (caller) => caller.extension.allowsFileAccess);
  router.handle("extension.isAllowedIncognitoAccess", () => false);
  router.handle("extension.setUpdateUrlData", () => undefined);
}

function safeProtocol(url: string): string {
  try {
    return new URL(url).protocol;
  } catch {
    return "";
  }
}
