import type { ExtensionService } from "../service";
import { installBrowsingData } from "./browsingData";
import { installContexts } from "./contexts";
import { installCookies } from "./cookies";
import { installDeclarativeContent } from "./declarative-content";
import { installIdentity } from "./identity";
import { installManagement } from "./management";
import { installNotifications } from "./notifications";
import { installOmnibox } from "./omnibox";
import { installPageCapture } from "./page-capture";
import { installPermissions } from "./permissions";
import { installRuntime } from "./runtime";
import { installSearch } from "./search";
import { installSidePanel } from "./side-panel";
import { installTabGroups } from "./tab-groups";
import { installTabs } from "./tabs";
import { installTopSites } from "./topSites";
import { installTts } from "./tts";
import { installWebNavigation } from "./web-navigation";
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
  installNotifications(service);
  installPermissions(service);
  installCookies(service);
  installWebNavigation(service);
  installContexts(service);
  installTabGroups(service);
  installBrowsingData(service);
  installSearch(service);
  installTopSites(service);
  installPageCapture(service);
  installTts(service);
  installDeclarativeContent(service);
  installIdentity(service);
}
