import { countSkip } from "./cookie";
import type { SameSite, SkipReason, SourceCookie, SourceRead } from "./cookie";

export interface CookieWrite {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: SameSite;
  expirationDate?: number;
}

export interface ImportPlan {
  writes: CookieWrite[];
  skipped: Partial<Record<SkipReason, number>>;
}

const MAX_NAME_VALUE_BYTES = 4096;
const MAX_ATTRIBUTE_BYTES = 1024;
const FORBIDDEN = /[\x00-\x1f\x7f;]/;

// Bot-protection cookies are bound to the original browser's fingerprint and IP; carried over
// they make challenge pages loop instead of letting the site issue fresh ones.
const ANTI_BOT = /^(cf_clearance|__cf_bm|__cflb|datadome|_abck|bm_sz|bm_sv|ak_bmsc|_px.*|__px.*)$/i;

export function cookieUrl(host: string, path: string, secure: boolean): string {
  const bracketed = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `${secure ? "https" : "http"}://${bracketed}${path}`;
}

function sameHost(url: URL, host: string): boolean {
  return url.hostname === host || url.hostname === `[${host}]`;
}

function valid(cookie: SourceCookie): boolean {
  if (!cookie.host || !cookie.path.startsWith("/")) return false;
  if (FORBIDDEN.test(cookie.name) || FORBIDDEN.test(cookie.value) || cookie.name.includes("=")) return false;
  if (cookie.name !== cookie.name.trim() || cookie.value !== cookie.value.trim()) return false;
  if (Buffer.byteLength(cookie.name) + Buffer.byteLength(cookie.value) > MAX_NAME_VALUE_BYTES) return false;
  if (Buffer.byteLength(cookie.host) + 1 > MAX_ATTRIBUTE_BYTES || Buffer.byteLength(cookie.path) > MAX_ATTRIBUTE_BYTES) return false;
  const lower = cookie.name.toLowerCase();
  if (lower.startsWith("__secure-") && !cookie.secure) return false;
  if (lower.startsWith("__host-") && !(cookie.secure && cookie.hostOnly && cookie.path === "/")) return false;
  try {
    return sameHost(new URL(cookieUrl(cookie.host, cookie.path, cookie.secure)), cookie.host);
  } catch {
    return false;
  }
}

function identity(cookie: SourceCookie): string {
  return [cookie.hostOnly ? "host" : "domain", cookie.host, cookie.path, cookie.name].join("\n");
}

function recency(cookie: SourceCookie): number {
  return cookie.lastAccess ?? cookie.created ?? 0;
}

export function toWrite(cookie: SourceCookie): CookieWrite {
  return {
    url: cookieUrl(cookie.host, cookie.path, cookie.secure),
    name: cookie.name,
    value: cookie.value,
    ...(cookie.hostOnly ? {} : { domain: `.${cookie.host}` }),
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite === "no_restriction" && !cookie.secure ? "unspecified" : cookie.sameSite,
    ...(cookie.expires === null ? {} : { expirationDate: cookie.expires }),
  };
}

export function planImport(read: SourceRead, now = Date.now() / 1000): ImportPlan {
  const skipped = { ...read.skipped };
  const kept = new Map<string, SourceCookie>();
  for (const cookie of read.cookies) {
    if (cookie.partitioned) countSkip(skipped, "partitioned");
    else if (cookie.expires !== null && cookie.expires <= now) countSkip(skipped, "expired");
    else if (ANTI_BOT.test(cookie.name)) countSkip(skipped, "antiBot");
    else if (!valid(cookie)) countSkip(skipped, "invalid");
    else {
      const key = identity(cookie);
      const existing = kept.get(key);
      if (!existing || recency(cookie) > recency(existing)) kept.set(key, cookie);
    }
  }
  // Oldest first, so when a site is over Chromium's per-domain limit the stalest cookies are evicted.
  const writes = [...kept.values()].sort((a, b) => (a.created ?? 0) - (b.created ?? 0)).map(toWrite);
  return { writes, skipped };
}
