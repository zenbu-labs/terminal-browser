import type { Cookie, CookiesSetDetails } from "electron";

import type { LoadedExtension } from "../loaded";
import type { ExtensionService } from "../service";

const STORE_ID = "0";
const permission = "cookies";

interface CookieDetails {
  url?: string;
  name?: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  session?: boolean;
  storeId?: string;
  value?: string;
  httpOnly?: boolean;
  sameSite?: string;
  expirationDate?: number;
}

const CAUSES: Record<string, string> = {
  inserted: "explicit",
  "inserted-no-change-overwrite": "explicit",
  "inserted-no-value-change-overwrite": "explicit",
  explicit: "explicit",
  overwrite: "overwrite",
  expired: "expired",
  evicted: "evicted",
  "expired-overwrite": "expired_overwrite",
};

// The URL Chrome checks host permissions against for a cookie.
export function cookieUrl(cookie: { domain?: string; secure?: boolean }): string {
  const host = (cookie.domain ?? "").replace(/^\./, "");
  return `${cookie.secure ? "https" : "http"}://${host}/`;
}

function chromeCookie(cookie: Cookie): chrome.cookies.Cookie {
  const result: chrome.cookies.Cookie = {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain ?? "",
    hostOnly: cookie.hostOnly ?? !(cookie.domain ?? "").startsWith("."),
    path: cookie.path ?? "/",
    secure: cookie.secure ?? false,
    httpOnly: cookie.httpOnly ?? false,
    sameSite: (cookie.sameSite ?? "unspecified") as chrome.cookies.SameSiteStatus,
    session: cookie.session ?? cookie.expirationDate === undefined,
    storeId: STORE_ID,
  };
  if (!result.session && cookie.expirationDate !== undefined) result.expirationDate = cookie.expirationDate;
  return result;
}

function checkStore(storeId: string | undefined) {
  // fixme: placeholder copy
  if (storeId !== undefined && storeId !== STORE_ID) throw new Error(`Invalid cookie store id: "${storeId}".`);
}

function parseUrl(raw: unknown): URL {
  try {
    return new URL(String(raw));
  } catch {
    // fixme: placeholder copy
    throw new Error(`Invalid url: "${raw}".`);
  }
}

function checkHost(extension: LoadedExtension, url: URL) {
  // fixme: placeholder copy
  if (!extension.hasHostAccess(url.href)) throw new Error(`No host permissions for cookies at url: "${url.href}".`);
}

function domainMatches(cookieDomain: string, filter: string): boolean {
  const domain = cookieDomain.replace(/^\./, "").toLowerCase();
  const wanted = filter.replace(/^\./, "").toLowerCase();
  return domain === wanted || domain.endsWith(`.${wanted}`);
}

export function installCookies(service: ExtensionService) {
  const { router } = service;
  const cookies = service.session.cookies;

  const matching = async (url: URL, name: string) => {
    const found = await cookies.get({ url: url.href, name });
    return found.sort((a, b) => (b.path ?? "").length - (a.path ?? "").length);
  };

  router.handle(
    "cookies.get",
    async (caller, value) => {
      const details = (value ?? {}) as CookieDetails;
      const url = parseUrl(details.url);
      checkHost(caller.extension, url);
      checkStore(details.storeId);
      const [cookie] = await matching(url, String(details.name ?? ""));
      return cookie ? chromeCookie(cookie) : null;
    },
    { permission },
  );

  router.handle(
    "cookies.getAll",
    async (caller, value) => {
      const details = (value ?? {}) as CookieDetails;
      const url = details.url !== undefined ? parseUrl(details.url) : null;
      checkStore(details.storeId);
      const filter: Parameters<typeof cookies.get>[0] = {};
      if (url) filter.url = url.href;
      if (details.name !== undefined) filter.name = details.name;
      if (details.path !== undefined) filter.path = details.path;
      if (details.secure !== undefined) filter.secure = details.secure;
      if (details.session !== undefined) filter.session = details.session;
      const found = await cookies.get(filter);
      return found
        .filter((cookie) => details.domain === undefined || domainMatches(cookie.domain ?? "", details.domain))
        .filter((cookie) => caller.extension.hasHostAccess(cookieUrl(cookie)))
        .map(chromeCookie);
    },
    { permission },
  );

  router.handle(
    "cookies.set",
    async (caller, value) => {
      const details = (value ?? {}) as CookieDetails;
      const url = parseUrl(details.url);
      checkHost(caller.extension, url);
      checkStore(details.storeId);
      const name = details.name ?? "";
      // Unlike Electron's defaults, Chrome leaves sameSite unspecified and secure off.
      const set: CookiesSetDetails = {
        url: url.href,
        name,
        value: details.value ?? "",
        secure: details.secure ?? false,
        sameSite: (details.sameSite ?? "unspecified") as CookiesSetDetails["sameSite"],
      };
      if (details.domain !== undefined) set.domain = details.domain;
      if (details.path !== undefined) set.path = details.path;
      if (details.httpOnly !== undefined) set.httpOnly = details.httpOnly;
      if (details.expirationDate !== undefined) set.expirationDate = details.expirationDate;
      try {
        await cookies.set(set);
      } catch {
        // fixme: placeholder copy
        throw new Error(`Failed to parse or set cookie named "${name}".`);
      }
      const found = await cookies.get({ url: url.href, name });
      const wantedPath = details.path;
      const cookie =
        found.find((c) => (wantedPath === undefined || c.path === wantedPath) && (details.domain === undefined || domainMatches(c.domain ?? "", details.domain))) ??
        found[0];
      return cookie ? chromeCookie(cookie) : null;
    },
    { permission },
  );

  router.handle(
    "cookies.remove",
    async (caller, value) => {
      const details = (value ?? {}) as CookieDetails;
      const url = parseUrl(details.url);
      checkHost(caller.extension, url);
      checkStore(details.storeId);
      const name = String(details.name ?? "");
      await cookies.remove(url.href, name);
      return { url: url.href, name, storeId: STORE_ID };
    },
    { permission },
  );

  router.handle(
    "cookies.getAllCookieStores",
    () => {
      const tabIds = service.allTabs().map(({ tab }) => tab.contentsId!);
      return [{ id: STORE_ID, tabIds }];
    },
    { permission },
  );

  cookies.on("changed", (_event, cookie, cause, removed) => {
    const url = cookieUrl(cookie);
    const info = { removed, cookie: chromeCookie(cookie), cause: CAUSES[cause] ?? "explicit" };
    service.broadcast("cookies.onChanged", (extension) =>
      extension.hasApiPermission(permission) && extension.hasHostAccess(url) ? [info] : null,
    );
  });
}
