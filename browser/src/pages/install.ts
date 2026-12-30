import type { Extensions } from "@zenbu-labs/pixel";

import { tabOfContents } from "../extensions";
import { extensionsHandlers } from "./extensions-api";
import { guardInternalNavigation, installInternalApi, pageNotifier } from "./internal";
import { listenForUserActivation } from "./user-activation";

export function installPages(extensions: Extensions) {
  listenForUserActivation();
  installInternalApi({ extensions: extensionsHandlers() }, (contents) => tabOfContents(contents.id) !== null);
  extensions.onChange(pageNotifier("extensions"));
  guardInternalNavigation();
}
