import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { CrxError, downloadStoreCrx, readZipFile, unzipTo, verifyCrx } from "./crx";
import type { VerifyOptions } from "./crx";
import { ManifestError, checkManifest, displayName } from "./records";
import type { StoredExtension } from "./records";
import { addedPermissionWarnings, asManifest, grantedByInstall, isPrivilegeIncrease, permissionWarnings } from "./manifest";
import type { RequestedPermissions } from "./manifest";
import type { ExtensionSource } from "./types";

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
  record: Pick<StoredExtension, "grantedPermissions" | "grantedOrigins">,
): RequestedPermissions {
  const installed = grantedByInstall(asManifest(manifest));
  return {
    api: [...installed.api, ...record.grantedPermissions],
    hosts: [...installed.hosts, ...record.grantedOrigins],
    scriptableHosts: installed.scriptableHosts,
  };
}

export function newPermissionWarnings(accepted: RequestedPermissions, manifest: Record<string, unknown>): string[] {
  return addedPermissionWarnings(accepted, grantedByInstall(asManifest(manifest)));
}

export function permissionsIncreased(accepted: RequestedPermissions, after: Record<string, unknown>): boolean {
  return isPrivilegeIncrease(accepted, grantedByInstall(asManifest(after)));
}

export function sourceFor(pkg: ExtensionPackage): ExtensionSource {
  return pkg.fromWebStore ? "store" : "file";
}

export function unpackPackage(pkg: ExtensionPackage, dir: string): void {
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
}

export function readInstalledManifest(record: Pick<StoredExtension, "path">): Record<string, unknown> | null {
  try {
    return parseJson(fs.readFileSync(path.join(record.path, "manifest.json")), "manifest.json");
  } catch {
    return null;
  }
}
