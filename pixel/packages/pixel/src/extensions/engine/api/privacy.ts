import type { ExtensionService } from "../service";

const permission = "privacy";

export function installPrivacy(service: ExtensionService) {
  const { router, privacy } = service;

  router.handle("privacy.get", (caller, key, raw) => privacy.get(caller.extension.id, key, raw), { permission });
  router.handle("privacy.set", (caller, key, raw) => privacy.set(caller.extension.id, key, raw), { permission });
  router.handle("privacy.clear", (caller, key, raw) => privacy.clear(caller.extension.id, key, raw), { permission });

  service.onUnload((extensionId) => privacy.extensionUnloaded(extensionId));
}
