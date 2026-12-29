import type { StartEngine } from "../extensions/link";
import type { PageHost } from "./host";

interface BrowserHost extends Pick<typeof import("electron"), "app" | "screen" | "clipboard"> {
  PageHost: typeof PageHost;
  clearFavicons: typeof import("./favicon").clearFavicons;
  installEmbedderApi: typeof import("./session").installEmbedderApi;
  uninstallEmbedderApi: typeof import("./session").uninstallEmbedderApi;
  broadcastTheme: typeof import("./session").broadcastTheme;
  startExtensions: StartEngine;
  flushSessions: typeof import("./session").flushSessions;
}

export let browserHost: BrowserHost | undefined;

export function provideBrowserHost(host: BrowserHost) {
  browserHost = host;
}
