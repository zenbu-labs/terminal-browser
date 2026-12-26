import fs from "node:fs";
import path from "node:path";

import { app, ipcMain, session as electronSession, webContents as allWebContents } from "electron";
import type { IpcMainInvokeEvent, WebContents } from "electron";

import { canonicalUrl } from "../canonical-url";
import { hadRecentInput } from "../extensions/user-activation";
import { INTERNAL_API, INTERNAL_CHANGED_CHANNEL, internalChannel } from "./internal-api";
import type { InternalHost } from "./internal-api";

export type InternalHandler = (sender: WebContents, ...args: unknown[]) => unknown;

export type InternalHandlers = { [H in InternalHost]: Record<(typeof INTERNAL_API)[H][number], InternalHandler> };

export const INTERNAL_SCHEME = "terminal-browser";

type InternalMethod<H extends InternalHost> = (typeof INTERNAL_API)[H][number];

export const CALLS_WITHOUT_USER_ACTIVATION: { [H in InternalHost]: readonly InternalMethod<H>[] } = {
  extensions: ["list", "developerMode", "completePath", "importFind", "importInstall"],
};

function preloadPath(): string {
  const candidates = [path.join(__dirname, "..", "internal-preload.js"), path.join(__dirname, "internal-preload.js")];
  const found = candidates.find((file) => fs.existsSync(file));
  // fixme: placeholder copy
  if (!found) throw new Error(`internal page preload missing (looked in ${candidates.join(", ")})`);
  return found;
}

export function isInternalUrl(url: string): boolean {
  return canonicalUrl(url)?.scheme === INTERNAL_SCHEME || /^terminal-browser:/i.test(url.trim());
}

export function internalHostOf(url: string): string | null {
  const parsed = canonicalUrl(url);
  return parsed?.scheme === INTERNAL_SCHEME ? parsed.host : null;
}

export function allowedInternalCall<H extends InternalHost>(
  event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">,
  host: H,
  method: InternalMethod<H>,
  isTab: (contents: WebContents) => boolean,
): boolean {
  const frame = event.senderFrame;
  return (
    frame !== null &&
    frame.parent === null &&
    frame === event.sender.mainFrame &&
    frame.origin === `${INTERNAL_SCHEME}://${host}` &&
    event.sender.session === electronSession.defaultSession &&
    isTab(event.sender) &&
    ((CALLS_WITHOUT_USER_ACTIVATION[host] as readonly string[]).includes(method) || hadRecentInput(event.sender))
  );
}

export function installInternalApi(handlers: InternalHandlers, isTab: (contents: WebContents) => boolean) {
  electronSession.defaultSession.registerPreloadScript({ type: "frame", filePath: preloadPath() });
  for (const host of Object.keys(INTERNAL_API) as InternalHost[]) {
    const pageHandlers = handlers[host] as Record<string, InternalHandler>;
    for (const method of INTERNAL_API[host]) {
      ipcMain.handle(internalChannel(host, method), (event, ...args) => {
        // fixme: placeholder copy
        if (!allowedInternalCall(event, host, method, isTab)) throw new Error("Not allowed");
        return pageHandlers[method](event.sender, ...args);
      });
    }
  }
}

export function notifyPages(...hosts: InternalHost[]) {
  for (const contents of allWebContents.getAllWebContents()) {
    if (contents.isDestroyed()) continue;
    const host = internalHostOf(contents.getURL());
    if (host && (hosts as string[]).includes(host)) contents.send(INTERNAL_CHANGED_CHANNEL);
  }
}

export const PAGE_NOTIFY_MS = 250;

export function pageNotifier(host: InternalHost): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let quietAt = 0;
  return () => {
    timer ??= setTimeout(
      () => {
        timer = null;
        quietAt = Date.now() + PAGE_NOTIFY_MS;
        notifyPages(host);
      },
      Math.max(0, quietAt - Date.now()),
    );
  };
}

export function guardInternalNavigation() {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-frame-navigate", (event) => {
      if (!isInternalUrl(event.url)) return;
      const initiator = event.initiator?.origin ?? "";
      if (event.isMainFrame && (initiator === "" || isInternalUrl(initiator))) return;
      event.preventDefault();
    });
  });
}
