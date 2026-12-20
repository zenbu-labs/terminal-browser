import type { ExtensionService } from "../service";
import { installManagement } from "./management";
import { installOmnibox } from "./omnibox";
import { installRuntime } from "./runtime";
import { installSidePanel } from "./side-panel";
import { installTabs } from "./tabs";
import { installWindows } from "./windows";

// One install function per chrome.* namespace; each registers its handlers on the router.
export function installApis(service: ExtensionService) {
  service.actions.install(service);
  installTabs(service);
  installWindows(service);
  installManagement(service);
  installRuntime(service);
  service.menus.install(service);
  service.commands.install(service);
  installOmnibox(service);
  installSidePanel(service);
}
