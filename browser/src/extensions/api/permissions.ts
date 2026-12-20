import type { LoadedExtension } from "../loaded";
import { matchesUrlPatternPath, parseMatchPattern } from "../manifest";
import type { MatchPattern } from "../manifest";
import type { ExtensionService } from "../service";

interface Permissions {
  permissions?: string[];
  origins?: string[];
}

// Whether every URL `inner` matches is also matched by `outer`.
export function patternCovers(outer: MatchPattern, inner: MatchPattern): boolean {
  if (inner.all) return outer.all;
  if (!inner.schemes.every((scheme) => outer.schemes.includes(scheme))) return false;
  if (outer.all) return true;
  if (outer.port !== "*" && inner.port !== outer.port) return false;
  if (outer.host !== "*") {
    if (inner.host === "*") return false;
    const sameHost = inner.host === outer.host;
    const subdomain = outer.subdomains && inner.host.endsWith(`.${outer.host}`);
    if (!sameHost && !subdomain) return false;
    if (inner.subdomains && !outer.subdomains) return false;
  }
  return matchesUrlPatternPath(inner.path, outer.path);
}

function parseOrigins(origins: string[]): MatchPattern[] {
  return origins.map((origin) => {
    const parsed = parseMatchPattern(origin);
    // fixme: placeholder copy
    if (!parsed) throw new Error(`Invalid value for origin pattern ${origin}: Invalid scheme.`);
    return parsed;
  });
}

function coveredBy(sources: string[], pattern: MatchPattern): boolean {
  return sources.some((source) => {
    const outer = parseMatchPattern(source);
    return outer !== null && patternCovers(outer, pattern);
  });
}

function grantedHosts(extension: LoadedExtension): string[] {
  const scripts = (extension.manifest.content_scripts ?? []).flatMap((script) => script.matches ?? []);
  return [...new Set([...extension.hosts, ...scripts])];
}

// The read-only half of chrome.permissions: what the extension holds. Granting or removing permissions at
// runtime needs pixel's Electron patches.
export function installPermissions(service: ExtensionService) {
  const { router } = service;

  router.handle("permissions.getAll", (caller) => ({ permissions: caller.extension.apis, origins: grantedHosts(caller.extension) }));

  router.handle("permissions.contains", (caller, value) => {
    const extension = caller.extension;
    const request = (value ?? {}) as Permissions;
    const patterns = parseOrigins(request.origins ?? []);
    const hosts = grantedHosts(extension);
    return (
      (request.permissions ?? []).every((permission) => extension.hasApiPermission(permission)) &&
      patterns.every((pattern) => coveredBy(hosts, pattern))
    );
  });
}
