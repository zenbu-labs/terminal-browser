import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DEFAULT_PRODVERSION, CrxError, checkStoreUpdates, downloadUpdate, readZipFile } from "./crx";
import type { Manifest } from "./manifest";
import { asManifest, grantedByInstall, pickIcon } from "./manifest";
import {
  acceptedPermissions,
  fetchStorePackage,
  installWarnings,
  newPermissionWarnings,
  packageFromCrx,
  permissionsIncreased,
  readCrxFile,
  readInstalledManifest,
  sourceFor,
  unpackPackage,
} from "./package";
import type { ExtensionPackage } from "./package";
import { ManifestError, isExtensionId } from "./records";
import type { AppRecords, StoredExtension } from "./records";
import type { BeginInstall, EngineCalls } from "./link";
import type { DisabledReason, InstallOptions, InstallResult, PromptRequest, UpdateResult, WindowId } from "./types";

export type ExtensionErrorCode = "already_installed" | "in_progress";

export class ExtensionError extends Error {
  constructor(
    readonly code: ExtensionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface InstallerHost {
  readonly records: AppRecords;
  engine(): EngineCalls | null;
  prompt(request: PromptRequest): Promise<boolean>;
  changed(): void;
}

// fixme: placeholder copy
const ALREADY_INSTALLED = "This item is already installed";
const USER_CANCELLED = "User cancelled install";
const NO_BEGIN = "* does not match a previous call to beginInstallWithManifest3";

const UPDATE_INTERVAL_MS = 5 * 60 * 60 * 1000;
const FIRST_UPDATE_DELAY_MS = 60 * 1000;
const STORE_HOSTS = new Set(["chromewebstore.google.com", "chrome.google.com"]);

const chromeVersion = () => process.versions.chrome ?? DEFAULT_PRODVERSION;

export function storeIdOf(target: string): string | null {
  if (isExtensionId(target)) return target;
  if (!URL.canParse(target)) return null;
  const url = new URL(target);
  if (!STORE_HOSTS.has(url.hostname)) return null;
  return url.pathname.split("/").find(isExtensionId) ?? null;
}

export class Installer {
  private readonly installing = new Set<string>();
  private readonly approved = new Map<string, ExtensionPackage>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: InstallerHost) {}

  async install(target: string, options: InstallOptions = {}): Promise<InstallResult | null> {
    const id = storeIdOf(target);
    if (!id) {
      const pkg = readCrxFile(path.resolve(target));
      return this.guard(pkg.id, () => this.approveAndCommit(pkg, options));
    }
    this.refuseInstalled(id);
    return this.guard(id, async () => this.approveAndCommit(await fetchStorePackage(id, chromeVersion()), options));
  }

  private async approveAndCommit(pkg: ExtensionPackage, options: InstallOptions): Promise<InstallResult | null> {
    const accepted = options.acceptedPermissions;
    if (!accepted && !(await this.ask(pkg, options.windowId ?? null))) return null;
    if (accepted && permissionsIncreased(accepted, pkg.manifest)) return this.commit(pkg, "permissions", options);
    return this.commit(pkg, options.enabled === false ? "user" : null, options);
  }

  async begin(id: string, windowId: WindowId | null): Promise<BeginInstall> {
    if (this.host.records.get(id)) return { result: "already_installed", error: ALREADY_INSTALLED };
    try {
      return await this.guard(id, async () => {
        const pkg = await fetchStorePackage(id, chromeVersion());
        if (!(await this.ask(pkg, windowId))) return { result: "user_cancelled", error: USER_CANCELLED };
        this.approved.set(id, pkg);
        return { result: "" };
      });
    } catch (error) {
      return failure(error);
    }
  }

  async complete(id: string): Promise<void> {
    const pkg = this.approved.get(id);
    if (!pkg) throw new Error(NO_BEGIN.replace("*", id));
    this.approved.delete(id);
    await this.guard(id, () => this.commit(pkg, null, {}));
  }

  private refuseInstalled(id: string) {
    // fixme: placeholder copy
    if (this.host.records.get(id)) throw new ExtensionError("already_installed", `${id} is already installed`);
  }

  private async guard<T>(id: string, run: () => Promise<T>): Promise<T> {
    // fixme: placeholder copy
    if (this.installing.has(id)) throw new ExtensionError("in_progress", `${id} is already being installed`);
    this.installing.add(id);
    try {
      return await run();
    } finally {
      this.installing.delete(id);
    }
  }

  private async ask(pkg: ExtensionPackage, windowId: WindowId | null): Promise<boolean> {
    const icon = packageIcon(pkg);
    try {
      return await this.host.prompt({
        kind: "install",
        extensionId: pkg.id,
        windowId,
        name: pkg.name,
        version: pkg.version,
        source: sourceFor(pkg),
        icon: icon?.file ?? null,
        warnings: installWarnings(pkg.manifest),
      });
    } finally {
      icon?.dispose();
    }
  }

  private unpack(pkg: ExtensionPackage): string {
    const dir = path.resolve(this.host.records.directory(pkg.id, pkg.version));
    unpackPackage(pkg, dir);
    return dir;
  }

  private recordFor(pkg: ExtensionPackage, dir: string, change: Partial<StoredExtension>): StoredExtension {
    const existing = this.host.records.get(pkg.id);
    const now = Date.now();
    return {
      ...newRecord(pkg.id, dir, now),
      ...existing,
      path: dir,
      version: pkg.version,
      name: pkg.name,
      source: sourceFor(pkg),
      enabled: true,
      disabledReason: null,
      acceptedPermissions: grantedByInstall(asManifest(pkg.manifest)),
      updatedAt: now,
      ...change,
    };
  }

  private async commit(pkg: ExtensionPackage, disabledReason: DisabledReason | null, options: InstallOptions): Promise<InstallResult> {
    const { records } = this.host;
    const previous = records.get(pkg.id);
    const dir = this.unpack(pkg);
    const change = {
      ...(disabledReason ? { enabled: false, disabledReason } : {}),
      ...(disabledReason === "permissions" ? { acceptedPermissions: options.acceptedPermissions } : {}),
    };
    records.save(this.recordFor(pkg, dir, change));
    if (!disabledReason) await this.start(pkg.id, previous, dir, options.verify);
    this.discard(previous, dir);
    this.host.changed();
    return { id: pkg.id, name: pkg.name, version: pkg.version, enabled: !disabledReason };
  }

  private async start(id: string, previous: StoredExtension | null, dir: string, verify?: (id: string) => Promise<void>) {
    try {
      await this.host.engine()?.load(id, previous ? "update" : "install", previous?.version ?? null);
      await verify?.(id);
    } catch (error) {
      await this.restore(id, previous, dir);
      throw error;
    }
  }

  private async restore(id: string, previous: StoredExtension | null, failedDir: string) {
    if (failedDir !== previous?.path) fs.rmSync(failedDir, { recursive: true, force: true });
    if (previous) return this.putBack(previous);
    this.host.records.remove(id);
    this.host.changed();
  }

  async putBack(previous: StoredExtension) {
    this.host.records.save(previous);
    if (previous.enabled) await Promise.resolve(this.host.engine()?.load(previous.id, null, null)).catch(() => {});
    this.host.changed();
  }

  private discard(previous: StoredExtension | null, keep: string) {
    if (previous && previous.source !== "unpacked" && previous.path !== keep) fs.rmSync(previous.path, { recursive: true, force: true });
  }

  async approve(id: string, windowId: WindowId | null): Promise<boolean> {
    const { records } = this.host;
    const record = records.get(id);
    if (record?.disabledReason !== "permissions") return false;
    const manifest = readInstalledManifest(record);
    const accepted = await this.host.prompt({
      kind: "update",
      extensionId: record.id,
      windowId,
      name: record.name,
      version: record.version,
      source: record.source,
      icon: manifest ? iconFile(record.path, manifest) : null,
      warnings: manifest ? newPermissionWarnings(record.acceptedPermissions, manifest) : [],
    });
    const current = records.get(id);
    if (!accepted || current?.disabledReason !== "permissions") return false;
    if (current.version !== record.version || current.path !== record.path) return this.approve(id, windowId);
    records.update(id, {
      enabled: true,
      disabledReason: null,
      ...(manifest ? { acceptedPermissions: grantedByInstall(asManifest(manifest)) } : {}),
      updatedAt: Date.now(),
    });
    await this.host.engine()?.setEnabled(id, true);
    this.host.changed();
    return true;
  }

  async update(id?: string): Promise<UpdateResult[]> {
    const { records } = this.host;
    const store = records.list().filter((record) => record.source === "store" && (id === undefined || record.id === id));
    if (store.length === 0) return [];
    const available = await checkStoreUpdates(store.map(({ id, version }) => ({ id, version })), chromeVersion());
    const checked = Date.now();
    for (const record of store) records.update(record.id, { lastUpdateCheck: checked });
    const results: UpdateResult[] = [];
    for (const update of available) {
      const current = records.get(update.id);
      if (!current || this.installing.has(current.id)) continue;
      const base = { id: current.id, name: current.name, previousVersion: current.version, version: update.version };
      try {
        const pkg = packageFromCrx(await downloadUpdate(update), { expectedId: current.id, requireWebStore: true });
        const latest = records.get(current.id);
        if (latest?.source !== "store" || latest.version !== current.version) continue;
        results.push({ ...base, version: pkg.version, status: await this.guard(current.id, () => this.applyUpdate(pkg, latest)) });
      } catch (error) {
        results.push({ ...base, status: "failed", error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (results.length > 0) this.host.changed();
    return results;
  }

  private async applyUpdate(pkg: ExtensionPackage, current: StoredExtension): Promise<"updated" | "needs_permission"> {
    const { records } = this.host;
    const waiting = current.disabledReason === "permissions";
    const accepted = waiting ? current.acceptedPermissions : acceptedPermissions(readInstalledManifest(current) ?? {}, current);
    const increased = waiting || permissionsIncreased(accepted, pkg.manifest);
    const dir = this.unpack(pkg);
    records.save(
      this.recordFor(pkg, dir, {
        enabled: current.enabled && !increased,
        disabledReason: increased ? "permissions" : current.disabledReason,
        ...(increased ? { acceptedPermissions: accepted } : {}),
      }),
    );
    if (increased) await this.host.engine()?.unload(pkg.id);
    else if (current.enabled) await this.start(pkg.id, current, dir);
    this.discard(current, dir);
    return increased ? "needs_permission" : "updated";
  }

  startPeriodicChecks() {
    if (this.timer) return;
    const checks = this.host.records.list().filter((record) => record.source === "store").map((record) => record.lastUpdateCheck ?? 0);
    const due = checks.length > 0 ? Math.min(...checks) + UPDATE_INTERVAL_MS - Date.now() : UPDATE_INTERVAL_MS;
    const schedule = (delay: number) => {
      this.timer = setTimeout(() => {
        void this.update()
          .catch(() => [])
          .finally(() => schedule(UPDATE_INTERVAL_MS));
      }, delay);
      this.timer.unref();
    };
    schedule(Math.max(FIRST_UPDATE_DELAY_MS, due));
  }
}

export function newRecord(id: string, dir: string, now: number): StoredExtension {
  return {
    id,
    path: dir,
    version: "0",
    name: "",
    source: "unpacked",
    enabled: true,
    disabledReason: null,
    acceptedPermissions: { api: [], hosts: [] },
    allowUserScripts: false,
    allowFileAccess: false,
    shortcuts: {},
    onToolbar: true,
    grantedPermissions: [],
    grantedOrigins: [],
    events: [],
    opensSidePanel: false,
    collectErrors: false,
    voices: null,
    uninstallUrl: null,
    announcedVersion: null,
    installedAt: now,
    updatedAt: now,
    lastUpdateCheck: null,
  };
}

function failure(error: unknown): BeginInstall {
  if (error instanceof ExtensionError) return { result: "install_in_progress", error: error.message };
  if (error instanceof ManifestError) return { result: "manifest_error", error: error.message };
  if (error instanceof CrxError) {
    if (error.code === "not_found" || error.code === "wrong_id") return { result: "invalid_id", error: error.message };
    return { result: "install_error", error: error.message };
  }
  return { result: "unknown_error", error: error instanceof Error ? error.message : String(error) };
}

function manifestIcon(manifest: Record<string, unknown>): string | null {
  return pickIcon((manifest as unknown as Manifest).icons, 128)?.replace(/^\//, "") ?? null;
}

function iconFile(dir: string, manifest: Record<string, unknown>): string | null {
  const relative = manifestIcon(manifest);
  if (!relative) return null;
  const file = path.resolve(dir, relative);
  return file.startsWith(`${dir}${path.sep}`) && fs.existsSync(file) ? file : null;
}

function packageIcon(pkg: ExtensionPackage): { file: string; dispose(): void } | null {
  const relative = manifestIcon(pkg.manifest);
  if (!relative) return null;
  let dir: string | null = null;
  try {
    const bytes = readZipFile(pkg.archive, relative);
    if (!bytes) return null;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-extension-icon-"));
    const ext = path.extname(relative).toLowerCase();
    const file = path.join(dir, `icon${/^\.[a-z0-9]+$/.test(ext) ? ext : ".png"}`);
    fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
    const created = dir;
    return { file, dispose: () => fs.rmSync(created, { recursive: true, force: true }) };
  } catch {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
}
