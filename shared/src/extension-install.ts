import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { CrxError, checkStoreUpdates, downloadStoreCrx, downloadUpdate, readZipFile, unzipTo, verifyCrx } from "./crx";
import type { VerifyOptions } from "./crx";
import { extensionAcceptedPermissions, setExtensionAcceptedPermissions } from "./app-state";
import { ManifestError, checkManifest, deleteExtension, displayName, getExtension, saveExtension, updateExtension } from "./extensions";
import type { ExtensionRecord, ExtensionSource } from "./extensions";
import { addedPermissionWarnings, asManifest, grantedByInstall, isPrivilegeIncrease, permissionWarnings } from "./manifest";
import type { RequestedPermissions } from "./manifest";
import { EXTENSIONS_DIR } from "./paths";

export interface ExtensionPackage {
  id: string;
  name: string;
  version: string;
  manifest: Record<string, unknown>;
  publicKey: Buffer;
  fromWebStore: boolean;
  archive: Buffer;
}

function parseJson(bytes: Buffer, file: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8").replace(/^\ufeff/, ""));
  } catch (error) {
    // fixme: placeholder copy
    throw new ManifestError(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    // fixme: placeholder copy
    throw new ManifestError(`${file} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export function packageFromCrx(bytes: Buffer, options: VerifyOptions = {}): ExtensionPackage {
  const verified = verifyCrx(bytes, options);
  const manifestBytes = readZipFile(verified.archive, "manifest.json");
  // fixme: placeholder copy
  if (!manifestBytes) throw new ManifestError("The package has no manifest.json");
  const manifest = parseJson(manifestBytes, "manifest.json");
  checkManifest(manifest);
  return {
    id: verified.id,
    name: displayName(manifest, (file) => readZipFile(verified.archive, file)),
    version: String(manifest.version),
    manifest,
    publicKey: verified.publicKey,
    fromWebStore: verified.fromWebStore,
    archive: verified.archive,
  };
}

export async function fetchStorePackage(id: string, prodversion?: string): Promise<ExtensionPackage> {
  const bytes = await downloadStoreCrx(id, prodversion);
  return packageFromCrx(bytes, { expectedId: id, requireWebStore: true });
}

export function readCrxFile(file: string): ExtensionPackage {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch (error) {
    // fixme: placeholder copy
    throw new CrxError("not_found", `Cannot read ${file}: ${(error as NodeJS.ErrnoException).code ?? String(error)}`);
  }
  return packageFromCrx(bytes);
}

export function installWarnings(manifest: Record<string, unknown>): string[] {
  return permissionWarnings(grantedByInstall(asManifest(manifest)));
}

export function acceptedPermissions(
  manifest: Record<string, unknown>,
  record: Pick<ExtensionRecord, "grantedPermissions" | "grantedOrigins">,
): RequestedPermissions {
  const installed = grantedByInstall(asManifest(manifest));
  return {
    api: [...installed.api, ...record.grantedPermissions],
    hosts: [...installed.hosts, ...record.grantedOrigins],
    scriptableHosts: installed.scriptableHosts,
  };
}

export function newPermissionWarnings(id: string, manifest: Record<string, unknown>): string[] {
  const accepted = extensionAcceptedPermissions(id);
  if (!accepted) return installWarnings(manifest);
  return addedPermissionWarnings(accepted, grantedByInstall(asManifest(manifest)));
}

export function permissionsIncreased(accepted: RequestedPermissions, after: Record<string, unknown>): boolean {
  return isPrivilegeIncrease(accepted, grantedByInstall(asManifest(after)));
}

export function sourceFor(pkg: ExtensionPackage): ExtensionSource {
  return pkg.fromWebStore ? "webstore" : "crx";
}

export function unpackPackage(pkg: ExtensionPackage): string {
  const dir = path.join(EXTENSIONS_DIR, pkg.id, `${pkg.version}_0`);
  unzipTo(pkg.archive, dir);
  const file = path.join(dir, "manifest.json");
  let manifest: Record<string, unknown>;
  try {
    manifest = parseJson(fs.readFileSync(file), "manifest.json");
    checkManifest(manifest);
    // fixme: placeholder copy
    if (!isDeepStrictEqual(manifest, pkg.manifest)) throw new ManifestError("The unpacked manifest.json differs from the package's");
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  manifest.key = pkg.publicKey.toString("base64");
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

export function removeOtherVersions(id: string, keep: string): void {
  const root = path.join(EXTENSIONS_DIR, id);
  let entries: string[];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const entry of entries) {
    const dir = path.join(root, entry);
    if (dir !== keep) fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function restoreExtension(id: string, previous: ExtensionRecord | null, failedDir: string): void {
  if (previous) saveExtension(previous);
  else deleteExtension(id);
  if (failedDir !== previous?.path) fs.rmSync(failedDir, { recursive: true, force: true });
}

export function recordForPackage(pkg: ExtensionPackage, dir: string, change: Partial<ExtensionRecord> = {}): ExtensionRecord {
  const existing = getExtension(pkg.id);
  const now = Date.now();
  return {
    id: pkg.id,
    path: dir,
    version: pkg.version,
    name: pkg.name,
    source: sourceFor(pkg),
    enabled: true,
    disabledReason: null,
    pinned: existing?.pinned ?? true,
    grantedPermissions: existing?.grantedPermissions ?? [],
    grantedOrigins: existing?.grantedOrigins ?? [],
    shortcuts: existing?.shortcuts ?? {},
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    lastUpdateCheck: existing?.lastUpdateCheck ?? null,
    ...change,
  };
}

export function readInstalledManifest(record: Pick<ExtensionRecord, "path">): Record<string, unknown> | null {
  try {
    return parseJson(fs.readFileSync(path.join(record.path, "manifest.json")), "manifest.json");
  } catch {
    return null;
  }
}

export interface UpdateResult {
  id: string;
  name: string;
  previousVersion: string;
  version: string;
  record: ExtensionRecord | null;
  status: "updated" | "needs_permission" | "failed";
  error?: string;
}

export async function downloadStoreUpdates(records: ExtensionRecord[], prodversion?: string): Promise<UpdateResult[]> {
  const store = records.filter((record) => record.source === "webstore");
  if (store.length === 0) return [];
  const now = Date.now();
  const available = await checkStoreUpdates(
    store.map((record) => ({ id: record.id, version: record.version })),
    prodversion,
  );
  for (const record of store) updateExtension(record.id, { lastUpdateCheck: now, updatedAt: record.updatedAt });
  const results: UpdateResult[] = [];
  for (const update of available) {
    const current = store.find((record) => record.id === update.id)!;
    const base = { id: current.id, name: current.name, previousVersion: current.version, version: update.version };
    try {
      const pkg = packageFromCrx(await downloadUpdate(update), { expectedId: current.id, requireWebStore: true });
      const accepted = acceptedPermissions(readInstalledManifest(current) ?? {}, current);
      const dir = unpackPackage(pkg);
      const increased = current.disabledReason === "permissions_increase" || permissionsIncreased(accepted, pkg.manifest);
      if (increased && current.disabledReason !== "permissions_increase") setExtensionAcceptedPermissions(current.id, accepted);
      const record = recordForPackage(pkg, dir, {
        enabled: current.enabled && !increased,
        disabledReason: increased ? "permissions_increase" : current.disabledReason,
        lastUpdateCheck: now,
      });
      saveExtension(record);
      results.push({ ...base, version: pkg.version, record, status: increased ? "needs_permission" : "updated" });
    } catch (error) {
      results.push({ ...base, record: null, status: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
