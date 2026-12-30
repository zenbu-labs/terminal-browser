import { CrxError, ExtensionError, isExtensionId } from "@zenbu-labs/pixel";
import type { Extensions, InstallResult } from "@zenbu-labs/pixel";
import { checkStore, findImportSource, findImports } from "shared";
import type { ImportBrowser, ImportItem, ImportSource } from "shared";

export interface ImportResult {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  needsApproval: boolean;
}

const BACKGROUND_TABS_MS = 15_000;

function importFailure(error: unknown): string {
  if (error instanceof ExtensionError && error.code === "already_installed") return "Already installed";
  if (error instanceof CrxError) {
    if (error.code === "not_found" || error.code === "wrong_id") return "Not on the Chrome Web Store";
    if (error.code === "download_failed") return error.message;
    return "Signature check failed";
  }
  return error instanceof Error ? error.message : String(error);
}

export class Importer {
  private readonly importedAt = new Map<string, number>();

  constructor(private readonly extensions: Extensions) {}

  find(): Promise<ImportBrowser[]> {
    return findImports({ installed: (id) => this.extensions.get(id) !== null, checkStore: false });
  }

  checkStore(items: ImportItem[]): Promise<void> {
    return checkStore(items, process.versions.chrome);
  }

  enable(id: string, windowId: string): Promise<boolean> {
    return this.extensions.setEnabled(id, true, { windowId });
  }

  async install(browser: string, profile: string, id: string): Promise<ImportResult> {
    if (!isExtensionId(id)) throw new Error(`${id} is not an extension id`);
    const source = findImportSource(browser, profile, id);
    if (!source || source.item.status !== "ready") throw new Error("Not in this profile");
    try {
      this.importedAt.set(id, Date.now());
      const installed = await this.add(source);
      if (!installed) throw new Error("The install was cancelled");
      return { ...installed, needsApproval: !installed.enabled && source.item.enabled };
    } catch (error) {
      throw new Error(importFailure(error));
    }
  }

  private add({ item, accepted }: ImportSource): Promise<InstallResult | null> {
    if (!item.folder) return this.extensions.install(item.id, { acceptedPermissions: accepted, enabled: item.enabled });
    if (this.extensions.get(item.id)) throw new ExtensionError("already_installed", `${item.name} is already installed`);
    return this.extensions.loadUnpacked(item.folder, { enabled: item.enabled });
  }

  justImported(id: string): boolean {
    const at = this.importedAt.get(id);
    return at !== undefined && Date.now() - at < BACKGROUND_TABS_MS;
  }
}
