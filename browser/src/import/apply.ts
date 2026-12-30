import { BrowserWindow } from "electron";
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


export async function applyImport(session: Session, writes: CookieWrite[]): Promise<ApplyResult> {
  if (running.has(session)) throw new Error("an import into this session is already running");
  running.add(session);
  try {
    return await apply(session, writes);
  } finally {
    running.delete(session);
  }
}

// Cookies overlap when some host would receive both: a host-only cookie reaches only its own
// host, a domain cookie reaches its domain and every subdomain.
function overlapsImport(writes: CookieWrite[]): (cookie: Cookie) => boolean {
  const exactHosts = new Set(writes.filter((write) => write.domain === undefined).map(writeHost));
  const domains = new Set(writes.filter((write) => write.domain !== undefined).map(writeHost));
  const reached = new Set(writes.map(writeHost).flatMap(hostAndParents));
  return (cookie) => {
    const host = bareHost(cookie.domain ?? "");
    const coveredByDomain = hostAndParents(host).some((parent) => domains.has(parent));
    return cookie.hostOnly ? exactHosts.has(host) || coveredByDomain : coveredByDomain || reached.has(host);
  };
}

function identity(cookie: Cookie): string {
  return [cookie.name, cookie.domain, cookie.path, cookie.value].join("\n");
}

// Electron's cookie list includes partitioned cookies without saying so, and cookies.remove()
// deletes every partition. Writing an already-expired cookie deletes only the unpartitioned one
// with the same name, domain and path, and the cookies still listed afterwards were never removed.
async function removeUnpartitioned(session: Session, cookies: Cookie[]): Promise<Cookie[]> {
  await setAll(session, cookies.map((cookie) => ({ ...restoreWrite(cookie), expirationDate: 1 })));
  const remaining = new Map<string, number>();
  for (const cookie of await session.cookies.get({})) {
    remaining.set(identity(cookie), (remaining.get(identity(cookie)) ?? 0) + 1);
  }
  return cookies.filter((cookie) => {
    const left = remaining.get(identity(cookie)) ?? 0;
    if (left === 0) return true;
    remaining.set(identity(cookie), left - 1);
    return false;
  });
}

async function apply(session: Session, writes: CookieWrite[]): Promise<ApplyResult> {
  const overlapping = (await session.cookies.get({})).filter(overlapsImport(writes));
  const hosts = new Set([...writes.map(writeHost), ...overlapping.map((cookie) => bareHost(cookie.domain ?? ""))]);
  const site = (host: string) => hostAndParents(host).reverse().find((parent) => hosts.has(parent)) ?? host;

  const removed = await removeUnpartitioned(session, overlapping);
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

export async function copyCookies(from: Session, to: Session): Promise<void> {
  const partitioned = await partitionedCookies(from);
  const cookies = (await from.cookies.get({})).filter((cookie) => {
    if (!cookie.secure) return true;
    const left = partitioned.get(identity(cookie)) ?? 0;
    if (left > 0) partitioned.set(identity(cookie), left - 1);
    return left === 0;
  });
  await setAll(to, cookies.map(restoreWrite));
}

async function partitionedCookies(session: Session): Promise<Map<string, number>> {
  const window = new BrowserWindow({ show: false, webPreferences: { session } });
  try {
    await window.loadURL("about:blank");
    window.webContents.debugger.attach();
    const { cookies } = (await window.webContents.debugger.sendCommand("Storage.getCookies")) as {
      cookies: (Cookie & { partitionKey?: unknown })[];
    };
    const found = new Map<string, number>();
    for (const cookie of cookies) {
      if (cookie.partitionKey) found.set(identity(cookie), (found.get(identity(cookie)) ?? 0) + 1);
    }
    return found;
  } finally {
    window.destroy();
  }
}
