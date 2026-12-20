// The privileged calls each terminal-browser:// page may make. A page only
// gets the methods listed under its own host.
export const INTERNAL_API = {
  extensions: [
    "list",
    "setEnabled",
    "remove",
    "setPinned",
    "loadUnpacked",
    "reload",
    "clearErrors",
    "setErrorCollection",
    "setUserScriptsAllowed",
    "openUrl",
    "developerMode",
    "setDeveloperMode",
    "completePath",
    "setShortcut",
    "update",
    "importFind",
    "importStart",
    "importInstall",
  ],
} as const satisfies Record<string, readonly string[]>;

export type InternalHost = keyof typeof INTERNAL_API;

export const INTERNAL_CHANGED_CHANNEL = "tb-internal:changed";

export function internalChannel(host: string, method: string): string {
  return `tb-internal:${host}.${method}`;
}

export function isInternalHost(host: string): host is InternalHost {
  return Object.prototype.hasOwnProperty.call(INTERNAL_API, host);
}
