import fs from "node:fs";
import path from "node:path";

import { app, nativeImage } from "electron";
import type { Session } from "electron";

import { applyImport } from "./apply";
import { readChromiumCookies } from "./chromium";
import { ImportError } from "./cookie";
import type { SourceRead } from "./cookie";
import { readFirefoxCookies } from "./firefox";
import { readKeychainPassword } from "./keychain";
import { planImport } from "./plan";
import { readSafariCookies } from "./safari";
import { appPath } from "./sources";
import type { BrowserInfo, ImportProfile, ImportSource } from "./sources";

export { findSources } from "./sources";
export type { ImportProfile, ImportSource } from "./sources";
export { ImportError } from "./cookie";
export type { ImportFailure } from "./cookie";

export interface ImportSummary {
  imported: number;
  sites: number;
  skipped: number;
  restoredSites: number;
}

async function browserPassword(browser: BrowserInfo): Promise<Buffer> {
  for (const item of browser.keychain) {
    const result = await readKeychainPassword(item.service, item.account);
    if (result.found) return result.password;
    if (result.reason === "denied") throw new ImportError("keychainDenied", item.service);
    if (result.reason === "unavailable") throw new ImportError("keychainUnavailable", `${item.service}: ${result.status}`);
  }
  throw new ImportError("keychainMissing", browser.keychain.map((item) => item.service).join(", "));
}

function readProfile(browser: BrowserInfo, profile: ImportProfile): Promise<SourceRead> {
  if (browser.kind === "chromium") return readChromiumCookies(profile.cookies, () => browserPassword(browser));
  if (browser.kind === "firefox") return readFirefoxCookies(profile.cookies);
  return readSafariCookies(profile.cookies);
}

export async function importProfile(session: Session, source: ImportSource, profile: ImportProfile): Promise<ImportSummary> {
  const plan = planImport(await readProfile(source.browser, profile));
  const result = await applyImport(session, plan.writes);
  const skipped = Object.values(plan.skipped).reduce((sum, count) => sum + (count ?? 0), 0);
  return { imported: result.imported, sites: result.sites, skipped: skipped + result.rejected, restoredSites: result.restoredSites };
}

const icons = new Map<string, Promise<string | null>>();

export function browserIcon(browser: BrowserInfo): Promise<string | null> {
  let icon = icons.get(browser.id);
  if (!icon) {
    icon = renderIcon(browser);
    icons.set(browser.id, icon);
  }
  return icon;
}

async function renderIcon(browser: BrowserInfo): Promise<string | null> {
  const bundle = appPath(browser);
  if (!bundle) return null;
  try {
    const image = await nativeImage.createThumbnailFromPath(await fs.promises.realpath(bundle), { width: 64, height: 64 });
    if (image.isEmpty()) return null;
    const file = path.join(app.getPath("userData"), "import-icons", `${browser.id}.png`);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, image.toPNG());
    return file;
  } catch {
    return null;
  }
}
