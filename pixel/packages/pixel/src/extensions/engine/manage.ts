import { asManifest, optionsPage } from "../manifest";
import { readManifestFile } from "../records";
import type { StoredExtension } from "../records";
import { LoadedExtension } from "./loaded";
import type { ExtensionService } from "./service";

export type InstallReason = "install" | "update";

function pendingReason({ announcedVersion, version }: StoredExtension): InstallReason | null {
  if (announcedVersion === null) return "install";
  return announcedVersion === version ? null : "update";
}

export class ExtensionManagement {
  constructor(private readonly service: ExtensionService) {}

  async start(record: StoredExtension, reason = pendingReason(record), previousVersion = record.announcedVersion): Promise<LoadedExtension> {
    const extension = await this.service.load(record);
    if (reason) {
      extension.record = this.service.records.update(extension.id, { announcedVersion: extension.record.version }) ?? extension.record;
      const details = reason === "update" ? { reason, previousVersion: previousVersion ?? undefined } : { reason };
      void this.service.events.dispatchWaking(extension.id, "runtime.onInstalled", [details]);
      this.announce("management.onInstalled", this.managementInfo(extension));
    }
    return extension;
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    if (enabled) {
      const record = this.service.records.get(id);
      if (!record) return;
      this.announce("management.onEnabled", this.managementInfo(await this.start(record)));
      return;
    }
    const extension = this.service.get(id);
    const info = extension ? this.managementInfo(extension) : null;
    await this.service.unload(id);
    if (info) this.announce("management.onDisabled", { ...info, enabled: false });
  }

  async removed(id: string): Promise<void> {
    await this.service.unload(id);
    this.service.uninstalled(id);
    this.service.errors.delete(id);
    this.service.loadErrors.delete(id);
    try {
      await this.service.session.clearStorageData({ origin: `chrome-extension://${id}` });
    } catch {}
    this.announce("management.onUninstalled", id);
    this.service.changed();
  }

  private announce(event: string, value: unknown) {
    this.service.broadcast(event, (other) => (other.hasApiPermission("management") ? [value] : null));
  }

  describe(record: StoredExtension): chrome.management.ExtensionInfo | null {
    const loaded = this.service.get(record.id);
    if (loaded) return this.managementInfo(loaded);
    try {
      const extension = new LoadedExtension(record, asManifest(readManifestFile(record.path)));
      return {
        ...this.managementInfo(extension),
        enabled: record.enabled,
        ...(record.enabled ? {} : { disabledReason: record.disabledReason === "permissions" ? "permissions_increase" : "unknown" }),
      } as chrome.management.ExtensionInfo;
    } catch {
      return null;
    }
  }

  private managementInfo(extension: LoadedExtension): chrome.management.ExtensionInfo {
    const { record, manifest } = extension;
    const options = optionsPage(manifest);
    return {
      id: extension.id,
      name: record.name || extension.name,
      shortName: manifest.short_name ?? record.name ?? extension.name,
      description: manifest.description ?? "",
      version: manifest.version,
      versionName: manifest.version_name,
      mayDisable: true,
      enabled: record.enabled,
      type: "extension",
      offlineEnabled: false,
      optionsUrl: (options && extension.url(options)) || "",
      homepageUrl: manifest.homepage_url,
      hostPermissions: extension.hosts,
      permissions: extension.apis,
      installType: record.source === "unpacked" ? "development" : "normal",
      isApp: false,
      icons: Object.entries(manifest.icons ?? {}).map(([size, file]) => ({
        size: Number(size),
        url: extension.url(file) ?? "",
      })),
    } as chrome.management.ExtensionInfo;
  }
}
