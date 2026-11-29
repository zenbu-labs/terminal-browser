import type { Cookie, Session } from "electron";

import { bareHost } from "./cookie";
import { cookieUrl } from "./plan";
import type { CookieWrite } from "./plan";

export interface ApplyResult {
  imported: number;
  rejected: number;
  sites: number;
  restoredSites: number;
}

const BATCH = 64;
const running = new WeakSet<Session>();

function isIp(host: string): boolean {
  return host.includes(":") || /^\d+(\.\d+){3}$/.test(host);
}

function hostAndParents(host: string): string[] {
  if (isIp(host)) return [host];
  const labels = host.split(".");
  return labels.map((_, index) => labels.slice(index).join("."));
}

function writeHost(write: CookieWrite): string {
  return bareHost(write.domain ?? new URL(write.url).hostname.replace(/^\[|\]$/g, ""));
}

function restoreWrite(cookie: Cookie): CookieWrite {
  const host = bareHost(cookie.domain ?? "");
  const path = cookie.path ?? "/";
  return {
    url: cookieUrl(host, path, cookie.secure ?? false),
    name: cookie.name,
    value: cookie.value,
    ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
    path,
    secure: cookie.secure ?? false,
    httpOnly: cookie.httpOnly ?? false,
    sameSite: cookie.sameSite,
    ...(cookie.session || cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
  };
}

async function setAll(session: Session, writes: CookieWrite[]): Promise<boolean[]> {
  const results: boolean[] = [];
  for (let start = 0; start < writes.length; start += BATCH) {
    const batch = writes.slice(start, start + BATCH);
    const settled = await Promise.allSettled(batch.map((write) => session.cookies.set(write)));
    results.push(...settled.map((outcome) => outcome.status === "fulfilled"));
  }
  return results;
}

// fixme: placeholder copy
/**
 * Writes imported cookies so that every site they touch ends up holding only the imported
 * cookies: existing cookies that would be sent alongside them (same host, a parent domain or
 * a subdomain) are removed first. If none of a site's imported cookies are accepted, that
 * site's removed cookies are put back, so a failed import never signs the user out.
 */
export async function applyImport(session: Session, writes: CookieWrite[]): Promise<ApplyResult> {
  if (running.has(session)) throw new Error("an import into this session is already running");
  running.add(session);
  try {
    return await apply(session, writes);
  } finally {
    running.delete(session);
  }
}

async function apply(session: Session, writes: CookieWrite[]): Promise<ApplyResult> {
  const importedHosts = new Set(writes.map(writeHost));
  const importedChains = new Set([...importedHosts].flatMap(hostAndParents));
  const existing = await session.cookies.get({});
  const overlapping = existing.filter((cookie) => {
    const host = bareHost(cookie.domain ?? "");
    return importedChains.has(host) || hostAndParents(host).some((parent) => importedHosts.has(parent));
  });

  const hosts = new Set([...importedHosts, ...overlapping.map((cookie) => bareHost(cookie.domain ?? ""))]);
  const site = (host: string) => hostAndParents(host).reverse().find((parent) => hosts.has(parent)) ?? host;

  const removed: Cookie[] = [];
  try {
    for (const cookie of overlapping) {
      const host = bareHost(cookie.domain ?? "");
      await session.cookies.remove(cookieUrl(host, cookie.path ?? "/", cookie.secure ?? false), cookie.name);
      removed.push(cookie);
    }
  } catch (error) {
    await setAll(session, removed.map(restoreWrite));
    throw error;
  }

  const accepted = await setAll(session, writes);
  const importedBySite = new Map<string, number>();
  writes.forEach((write, index) => {
    const key = site(writeHost(write));
    importedBySite.set(key, (importedBySite.get(key) ?? 0) + (accepted[index] ? 1 : 0));
  });
  const failedSites = new Set([...importedBySite].filter(([, count]) => count === 0).map(([key]) => key));
  await setAll(
    session,
    removed.filter((cookie) => failedSites.has(site(bareHost(cookie.domain ?? "")))).map(restoreWrite),
  );
  await session.cookies.flushStore();

  const imported = accepted.filter(Boolean).length;
  return {
    imported,
    rejected: writes.length - imported,
    sites: importedBySite.size - failedSites.size,
    restoredSites: failedSites.size,
  };
}
