import type { ExtensionService } from "../service";

export function installTopSites(service: ExtensionService) {
  service.router.handle("topSites.get", () => service.app.topSites(), { permission: "topSites" });
}
