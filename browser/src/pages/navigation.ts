import { app, webContents } from "electron";
import type { WebContents } from "electron";

import type { ExtensionService } from "../extensions/service";
import { INTERNAL_SCHEME, internalHostOf } from "./internal";

const OVERRIDABLE = ["newtab"] as const;

type OverridablePage = (typeof OVERRIDABLE)[number];

// Like Chrome, the most recently loaded extension that overrides a page wins.
export function urlOverride(service: ExtensionService, page: OverridablePage): string | null {
  let found: string | null = null;
  for (const extension of service.loaded.values()) {
    const file = extension.manifest.chrome_url_overrides?.[page];
    if (file) found = extension.url(file) ?? found;
  }
  return found;
}

function followOverrides(service: ExtensionService, contents: WebContents) {
  contents.on("did-start-navigation", (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    const host = internalHostOf(details.url);
    if (!host || !(OVERRIDABLE as readonly string[]).includes(host)) return;
    const target = urlOverride(service, host as OverridablePage);
    if (!target) return;
    service.overridePage(contents.id, `chrome://${host}/`, target);
    setImmediate(() => !contents.isDestroyed() && void contents.loadURL(target));
  });
}

// Like Chrome's omnibox: empty on the new tab page, also when an extension replaced it.
export function addressBarUrl(url: string, replaced: string | null): string {
  const host = replaced ? new URL(replaced).host : internalHostOf(url);
  if (host === "newtab") return "";
  return replaced ? `${INTERNAL_SCHEME}://${host}/` : url;
}

export function overriddenNewTab(service: ExtensionService): string | null {
  return urlOverride(service, "newtab") ? `${INTERNAL_SCHEME}://newtab/` : null;
}

export function followUrlOverrides(service: ExtensionService) {
  service.onActivate(() => {
    const follow = (contents: WebContents) => {
      if (contents.session === service.session) followOverrides(service, contents);
    };
    app.on("web-contents-created", (_event, contents) => follow(contents));
    for (const contents of webContents.getAllWebContents()) follow(contents);
  });
}
