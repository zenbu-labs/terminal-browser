import { CrxError, ExtensionError, isExtensionId } from "@zenbu-labs/pixel";
import type { Extensions } from "@zenbu-labs/pixel";
import { findImportSource, findImports } from "shared";
import type { ImportBrowser } from "shared";

export interface ImportResult {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  needsApproval: boolean;
}

const BACKGROUND_TABS_MS = 15_000;

// fixme: placeholder copy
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
    return findImports({ installed: (id) => this.extensions.get(id) !== null, chromeVersion: process.versions.chrome });
  }

  async install(browser: string, profile: string, id: string): Promise<ImportResult> {
    // fixme: placeholder copy
    if (!isExtensionId(id)) throw new Error(`${id} is not an extension id`);
    const source = findImportSource(browser, profile, id);
    // fixme: placeholder copy
    if (!source || source.item.status !== "ready") throw new Error("Not in this profile");
    try {
      this.importedAt.set(id, Date.now());
      const installed = await this.extensions.install(id, { acceptedPermissions: source.accepted, enabled: source.item.enabled });
      // fixme: placeholder copy
      if (!installed) throw new Error("The install was cancelled");
      return { ...installed, needsApproval: !installed.enabled && source.item.enabled };
    } catch (error) {
      throw new Error(importFailure(error));
    }
  }

  justImported(id: string): boolean {
    const at = this.importedAt.get(id);
    return at !== undefined && Date.now() - at < BACKGROUND_TABS_MS;
  }
}
