import type { StoredExtension } from "../records";

import { PatternSet, hostPermissionPattern, manifestAction, optionalPermissions, patternMatches, requiredPermissions } from "../manifest";
import type { Manifest, MatchPattern } from "../manifest";
import { canonicalUrl } from "../canonical-url";
import type { CanonicalUrl } from "../canonical-url";

const USER_GESTURE_MS = 5_000;
const PAGE_SCHEMES = new Set(["http:", "https:", "file:", "ftp:", "ws:", "wss:", "chrome:", "chrome-extension:", "filesystem:", "data:", "uuid-in-package:"]);
const WEBSTORE_HOSTS = ["chrome.google.com", "chromewebstore.google.com"];

export const CANNOT_ACCESS_PAGE = "Cannot access contents of the page. Extension manifest must request permission to access the respective host.";

function cannotAccess(url: string, hasTabs: boolean): string {
  return hasTabs ? `Cannot access contents of url "${url}". Extension manifest must request permission to access this host.` : CANNOT_ACCESS_PAGE;
}

export function restrictedUrlError(url: string, extensionId: string, hasTabs: boolean): string | null {
  if (url === "about:blank" || url === "about:srcdoc") return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return cannotAccess(url, hasTabs);
  }
  if (!PAGE_SCHEMES.has(parsed.protocol)) return cannotAccess(url, hasTabs);
  if (WEBSTORE_HOSTS.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))) {
    return "The extensions gallery cannot be scripted.";
  }
  if (parsed.protocol === "chrome:") return "Cannot access a chrome:// URL";
  if (parsed.protocol === "chrome-extension:" && parsed.host !== extensionId) return "Cannot access a chrome-extension:// URL of different extension";
  return null;
}

export class LoadedExtension {
  readonly id: string;
  readonly path: string;
  readonly manifest: Manifest;
  record: StoredExtension;
  private apiPermissions = new Set<string>();
  private hostPermissions = new PatternSet([]);
  private hostAccess: MatchPattern[] = [];
  private lastUserGesture = 0;

  constructor(record: StoredExtension, manifest: Manifest) {
    this.id = record.id;
    this.path = record.path;
    this.manifest = manifest;
    this.record = record;
    this.computePermissions();
  }

  get name(): string {
    return this.manifest.name;
  }

  get allowsFileAccess(): boolean {
    return this.record.allowFileAccess;
  }

  get baseUrl(): string {
    return `chrome-extension://${this.id}/`;
  }

  url(relative: string): string | null {
    const resolved = canonicalUrl(relative, this.baseUrl);
    return resolved?.scheme === "chrome-extension" && resolved.host === this.id ? resolved.href : null;
  }

  hasAction(): boolean {
    return manifestAction(this.manifest) !== null || this.manifest.manifest_version >= 3;
  }

  refreshPermissions() {
    this.computePermissions();
  }

  private computePermissions() {
    const required = requiredPermissions(this.manifest);
    const granted = new Set(this.record.grantedPermissions);
    const grantedApis = optionalPermissions(this.manifest).api.filter((p) => granted.has(p));
    this.apiPermissions = new Set([...required.api, ...grantedApis]);
    const hosts = [...required.hosts, ...this.record.grantedOrigins];
    this.hostPermissions = new PatternSet(hosts);
    this.hostAccess = hosts.map(hostPermissionPattern).filter((pattern): pattern is MatchPattern => pattern !== null);
  }

  hasApiPermission(permission: string): boolean {
    return this.apiPermissions.has(permission);
  }

  get apis(): string[] {
    return [...this.apiPermissions];
  }

  get hosts(): string[] {
    return this.hostPermissions.sources;
  }

  get hasAllUrls(): boolean {
    return this.hostAccess.some((pattern) => pattern.all);
  }

  hasHostAccess(url: string): boolean {
    const parsed = canonicalUrl(url);
    if (!parsed) return false;
    if (this.isOwnUrl(parsed)) return true;
    if (parsed.scheme === "file" && !this.allowsFileAccess) return false;
    return this.hostAccess.some((pattern) => patternMatches(pattern, parsed.href));
  }

  pageAccessError(url: string): string | null {
    const hasTabs = this.hasApiPermission("tabs");
    const restricted = restrictedUrlError(url, this.id, hasTabs);
    if (restricted) return restricted;
    const parsed = canonicalUrl(url);
    if (parsed && !this.isOwnUrl(parsed) && this.hasHostAccess(url)) return null;
    return cannotAccess(url, hasTabs);
  }

  captureError(url: string): string | null {
    const parsed = canonicalUrl(url);
    const page = parsed?.scheme === "blob" || parsed?.scheme === "filesystem" ? canonicalUrl(parsed.origin ?? "") : parsed;
    if (page && this.isOwnUrl(page)) return null;
    return this.pageAccessError(page?.href ?? url);
  }

  couldRunOn(url: string): boolean {
    if (restrictedUrlError(url, this.id, false)) return false;
    return canonicalUrl(url)?.scheme !== "file" || this.allowsFileAccess;
  }

  private isOwnUrl(url: CanonicalUrl): boolean {
    return url.scheme === "chrome-extension" && url.host === this.id;
  }

  noteUserGesture() {
    this.lastUserGesture = Date.now();
  }

  hadRecentUserGesture(withinMs = USER_GESTURE_MS): boolean {
    return Date.now() - this.lastUserGesture <= withinMs;
  }

  canSeeTab(url: string): boolean {
    return this.hasApiPermission("tabs") || this.hasHostAccess(url);
  }
}
