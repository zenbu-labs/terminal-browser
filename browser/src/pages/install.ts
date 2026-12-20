import type { ExtensionService } from "../extensions/service";
import { extensionsHandlers } from "./extensions-api";
import { guardInternalNavigation, installInternalApi, pageNotifier } from "./internal";
import { followUrlOverrides } from "./navigation";

// The handlers behind every terminal-browser:// page that calls into the browser; a new page adds its host here.
export function installPages(service: ExtensionService) {
  installInternalApi({ extensions: extensionsHandlers() }, (contents) => service.tabRef(contents.id) !== null);
  service.onChange(pageNotifier("extensions"));
  guardInternalNavigation();
  followUrlOverrides(service);
}
