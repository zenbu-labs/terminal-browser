import { session as electronSession } from "electron";

import { installApis } from "./api";
import { DevReloader } from "./dev";
import { startExtensionService } from "./service";
import type { ExtensionService } from "./service";

export function startExtensions(): ExtensionService {
  const service = startExtensionService(electronSession.defaultSession);
  service.onActivate(() => {
    installApis(service);
    new DevReloader(service);
  });
  return service;
}
