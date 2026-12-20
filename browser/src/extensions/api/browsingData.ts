import type { ClearDataOptions } from "electron";

import { listExtensions } from "shared";

import { canonicalOrigin } from "../../canonical-url";
import { recentUrlsAt } from "../../session/recent-urls";
import type { ExtensionService } from "../service";

type DataType = keyof chrome.browsingData.DataTypeSet;
type RemovalOptions = chrome.browsingData.RemovalOptions;
type ElectronType = NonNullable<ClearDataOptions["dataTypes"]>[number];

// Electron's "cache" covers both the HTTP cache and Cache Storage.
const ELECTRON_TYPES: Partial<Record<DataType, ElectronType>> = {
  cache: "cache",
  cacheStorage: "cache",
  cookies: "cookies",
  localStorage: "localStorage",
  indexedDB: "indexedDB",
  serviceWorkers: "serviceWorkers",
  fileSystems: "fileSystems",
  webSQL: "webSQL",
};

const ORIGIN_FILTERABLE = new Set<DataType>(["cache", "cacheStorage", "cookies", "fileSystems", "indexedDB", "localStorage", "serviceWorkers", "webSQL"]);

const SUPPORTED: DataType[] = ["cache", "cacheStorage", "cookies", "fileSystems", "history", "indexedDB", "localStorage", "serviceWorkers", "webSQL"];

const SINGLE: Record<string, DataType> = {
  removeAppcache: "appcache",
  removeCache: "cache",
  removeCacheStorage: "cacheStorage",
  removeCookies: "cookies",
  removeDownloads: "downloads",
  removeFileSystems: "fileSystems",
  removeFormData: "formData",
  removeHistory: "history",
  removeIndexedDB: "indexedDB",
  removeLocalStorage: "localStorage",
  removePasswords: "passwords",
  removePluginData: "pluginData",
  removeServiceWorkers: "serviceWorkers",
  removeWebSQL: "webSQL",
};

// What browsingData.settings reports, like Chrome (which no longer lists appcache or webSQL).
const SETTINGS_TYPES: DataType[] = [
  "cache",
  "cacheStorage",
  "cookies",
  "downloads",
  "fileSystems",
  "formData",
  "history",
  "indexedDB",
  "localStorage",
  "passwords",
  "pluginData",
  "serviceWorkers",
];

function canonicalOrigins(origins: string[]): string[] {
  return origins.map((origin) => {
    const canonical = canonicalOrigin(origin);
    // fixme: placeholder copy
    if (canonical === null) throw new Error(`'${origin}' is not a valid origin.`);
    return canonical;
  });
}

export function installBrowsingData(service: ExtensionService) {
  const { router } = service;
  const options = { permission: "browsingData" };

  const remove = async (raw: unknown, dataToRemove: chrome.browsingData.DataTypeSet) => {
    const removal = (raw ?? {}) as RemovalOptions;
    const types = (Object.keys(dataToRemove) as DataType[]).filter((type) => dataToRemove[type]);
    // fixme: placeholder copy
    if (types.includes("passwords")) throw new Error("Requested data type is deprecated.");
    // fixme: placeholder copy
    if (removal.origins && removal.excludeOrigins) throw new Error("Origins and excludeOrigins can't be used together.");
    const requested = removal.origins && canonicalOrigins(removal.origins);
    const excluded = removal.excludeOrigins && canonicalOrigins(removal.excludeOrigins);
    const filtered = removal.origins ?? removal.excludeOrigins;
    if (filtered && types.some((type) => !ORIGIN_FILTERABLE.has(type))) {
      // fixme: placeholder copy
      throw new Error("At least one data type doesn't support filtering by origin.");
    }
    const since = removal.since ?? 0;
    const dataTypes = [...new Set(types.map((type) => ELECTRON_TYPES[type]).filter((type) => type !== undefined))];
    // Electron can only clear site data of every age, so a time range would remove more than asked.
    if (since > 0 && dataTypes.length > 0) {
      // fixme: placeholder copy
      throw new Error("Removing site data from a time range isn't supported; use since: 0.");
    }
    if (types.includes("history")) {
      const recent = recentUrlsAt(service.session.storagePath);
      if (since > 0) recent.forgetSince(since);
      else recent.clear();
    }
    const keepExtensions = !removal.originTypes?.extension;
    const origins = keepExtensions ? requested?.filter((origin) => !origin.startsWith("chrome-extension://")) : requested;
    if (origins?.length === 0 || dataTypes.length === 0) return;
    const excludeOrigins = [
      ...(excluded ?? []),
      ...(keepExtensions && !origins ? listExtensions().map((record) => `chrome-extension://${record.id}`) : []),
    ];
    const scope: ClearDataOptions = origins ? { origins } : excludeOrigins.length ? { excludeOrigins } : {};
    await service.session.clearData({ ...scope, dataTypes });
  };

  router.handle(
    "browsingData.remove",
    (_caller, removal, dataToRemove) => remove(removal, (dataToRemove ?? {}) as chrome.browsingData.DataTypeSet),
    options,
  );
  for (const [method, type] of Object.entries(SINGLE)) {
    router.handle(`browsingData.${method}`, (_caller, removal) => remove(removal, { [type]: true }), options);
  }

  router.handle(
    "browsingData.settings",
    () => ({
      options: { since: 0, originTypes: { unprotectedWeb: true, protectedWeb: false, extension: false } },
      dataToRemove: Object.fromEntries(SETTINGS_TYPES.map((type) => [type, SUPPORTED.includes(type)])),
      dataRemovalPermitted: Object.fromEntries(SETTINGS_TYPES.map((type) => [type, true])),
    }),
    options,
  );
}
