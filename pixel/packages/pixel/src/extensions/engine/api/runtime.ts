import { optionsPage } from "../../manifest";
import { NativeMessaging } from "../native-messaging";
import type { ExtensionService } from "../service";

export function installRuntime(service: ExtensionService) {
  const { router } = service;
  const native = new NativeMessaging(service);

  router.handle("runtime.openOptionsPage", async (caller) => {
    const page = optionsPage(caller.extension.manifest);
    const url = page ? caller.extension.url(page) : null;
    const window = service.currentWindow(caller);
    // fixme: placeholder copy
    if (!url || !window) throw new Error("Could not create an options page.");
    const strip = (value: string) => value.replace(/#.*$/, "");
    const open = window.all().find((tab) => strip(tab.state.url || tab.url) === strip(url));
    if (open) await service.activateTab({ window, tab: open });
    else await service.openTab({ window, url, active: true, extensionId: caller.extension.id });
  });

  router.handle("runtime.setUninstallURL", (caller, url) => {
    const value = String(url ?? "");
    // fixme: placeholder copy
    if (value && !/^https?:$/.test(safeProtocol(value))) throw new Error(`Invalid URL: "${value}".`);
    service.records.update(caller.extension.id, { uninstallUrl: value || null });
  });

  router.handle("runtime.requestUpdateCheck", () => ({ status: "no_update" }));

  router.handle("extension.isAllowedFileSchemeAccess", (caller) => caller.extension.allowsFileAccess);
  router.handle("extension.isAllowedIncognitoAccess", () => false);
  router.handle("extension.setUpdateUrlData", () => undefined);

  const permission = "nativeMessaging";
  router.handle("runtime.sendNativeMessage", (caller, name, message) => native.sendOnce(caller, name, message), { permission });
  router.handle("runtime.nativeConnect", (caller, portId, name) => native.connect(caller, portId, name), { permission });
  router.handle("runtime.nativePost", (caller, portId, message) => native.post(caller, portId, message), { permission });
  router.handle("runtime.nativeDisconnect", (caller, portId) => native.disconnect(caller, portId), { permission });
}

function safeProtocol(url: string): string {
  try {
    return new URL(url).protocol;
  } catch {
    return "";
  }
}
