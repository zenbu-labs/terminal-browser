import fs from "node:fs";
import path from "node:path";

import { app, ipcMain } from "electron";
import type { IpcMainInvokeEvent, WebContents } from "electron";

import { extensionIcon } from "../icons";
import type { BeginInstall } from "../link";
import { asManifest } from "../manifest";
import { isExtensionId, readManifestFile } from "../records";
import type { StoredExtension } from "../records";
import { hadRecentInput } from "./user-activation";
import { preloadPath } from "./service";
import type { ExtensionService } from "./service";
import type { TabRef } from "./window";

export const WEBSTORE_ORIGIN = "https://chromewebstore.google.com";

type Handler = (ref: TabRef, contents: WebContents, ...args: unknown[]) => unknown;

const USER_CANCELLED = "User cancelled install";
const INVALID_ID = "Invalid id";
const NO_BEGIN = "* does not match a previous call to beginInstallWithManifest3";
const GESTURE_REQUIRED = "This function must be called during a user gesture";
const UNINSTALL_GESTURE = "chrome.management.uninstall requires a user gesture.";
const ESCALATION_GESTURE = "Re-enabling an extension disabled due to permissions increase requires a user gesture.";
// fixme: placeholder copy
const SET_ENABLED_GESTURE = "chrome.management.setEnabled requires a user gesture.";

function brandedPreload(name: string): string {
  const source = fs.readFileSync(preloadPath("chrome-web-store-preload.js"), "utf8");
  const file = path.join(app.getPath("userData"), "pixel-web-store-preload.js");
  fs.writeFileSync(file, source.replaceAll('"__PIXEL_STORE_NAME__"', () => JSON.stringify(name)));
  return file;
}

export class WebStore {
  private readonly begun = new Set<string>();
  private lastState = new Map<string, boolean>();

  constructor(
    private readonly service: ExtensionService,
    name: string,
  ) {
    service.session.registerPreloadScript({ type: "frame", filePath: brandedPreload(name) });
    this.handle("begin-install", (ref, contents, details) => this.beginInstall(ref, contents, details));
    this.handle("complete-install", (_ref, contents, id) => this.completeInstall(contents, id));
    this.handle("install", (ref, contents, id) => this.legacyInstall(ref, contents, id));
    this.handle("extension-status", (_ref, _contents, id, manifest) => this.status(id, manifest));
    this.handle("management-get-all", () => this.service.records.list().map((record) => this.info(record)));
    this.handle("management-get", (_ref, _contents, id) => this.get(id));
    this.handle("management-set-enabled", (ref, contents, id, enabled) => this.setEnabled(ref, contents, id, enabled === true));
    this.handle("management-uninstall", (ref, contents, id) => this.uninstall(ref, contents, id));
    this.lastState = this.snapshot();
    service.onChange(() => this.announceChanges());
  }

  private handle(method: string, run: Handler) {
    ipcMain.handle(`pixel-webstore:${method}`, (event, ...args) => {
      const ref = this.storeTab(event);
      if (!ref) throw new Error(`chrome.webstorePrivate is not available here`);
      return run(ref, event.sender, ...args);
    });
  }

  private storeTab(event: IpcMainInvokeEvent): TabRef | null {
    const frame = event.senderFrame;
    if (!frame || frame.parent !== null || frame.origin !== WEBSTORE_ORIGIN) return null;
    if (event.sender.session !== this.service.session || event.sender.mainFrame !== frame) return null;
    return this.service.tabRef(event.sender.id);
  }

  private async beginInstall(ref: TabRef, contents: WebContents, details: unknown): Promise<BeginInstall> {
    const id = typeof details === "object" && details !== null ? (details as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || !isExtensionId(id)) return { result: "invalid_id", error: INVALID_ID };
    if (!hadRecentInput(contents)) return { result: "user_gesture_required", error: GESTURE_REQUIRED };
    const begun = await this.service.app.beginInstall(id, ref.window.key);
    if (begun.result === "") this.begun.add(`${contents.id}:${id}`);
    return begun;
  }

  private async completeInstall(contents: WebContents, id: unknown): Promise<void> {
    if (typeof id !== "string" || !isExtensionId(id)) throw new Error(INVALID_ID);
    if (!this.begun.delete(`${contents.id}:${id}`)) throw new Error(NO_BEGIN.replace("*", id));
    await this.service.app.completeInstall(id);
  }

  private async legacyInstall(ref: TabRef, contents: WebContents, id: unknown): Promise<void> {
    const begun = await this.beginInstall(ref, contents, { id });
    if (begun.result !== "") throw new Error(begun.error ?? begun.result);
    await this.completeInstall(contents, id);
  }

  private status(id: unknown, manifest: unknown): string {
    if (typeof id !== "string" || !isExtensionId(id)) throw new Error(INVALID_ID);
    const record = this.service.records.get(id);
    if (record) {
      if (!record.enabled) return "disabled";
      return this.service.loadErrors.has(id) && !this.service.get(id) ? "corrupted" : "enabled";
    }
    if (typeof manifest === "string" && manifest) {
      try {
        if ((JSON.parse(manifest) as { manifest_version?: unknown }).manifest_version === 2) return "deprecated_manifest_version";
      } catch {}
    }
    return "installable";
  }

  private get(id: unknown) {
    const record = typeof id === "string" ? this.service.records.get(id) : null;
    if (!record) throw new Error(`Failed to find extension with id ${String(id)}.`);
    return this.info(record);
  }

  private async setEnabled(ref: TabRef, contents: WebContents, id: unknown, enabled: boolean) {
    const record = typeof id === "string" ? this.service.records.get(id) : null;
    if (!record) throw new Error(`Failed to find extension with id ${String(id)}.`);
    if (enabled && record.disabledReason === "permissions") {
      if (!hadRecentInput(contents)) throw new Error(ESCALATION_GESTURE);
      if (!(await this.service.app.approve(record.id, ref.window.key))) throw new Error(USER_CANCELLED);
      return;
    }
    if (record.enabled === enabled) return;
    if (!hadRecentInput(contents)) throw new Error(SET_ENABLED_GESTURE);
    if (!(await this.confirm(enabled ? "enable" : "disable", ref, record))) throw new Error(USER_CANCELLED);
    if (this.service.records.get(record.id)) await this.service.app.setEnabled(record.id, enabled);
  }

  private async uninstall(ref: TabRef, contents: WebContents, id: unknown) {
    const record = typeof id === "string" ? this.service.records.get(id) : null;
    if (!record) throw new Error(`Failed to find extension with id ${String(id)}.`);
    if (!hadRecentInput(contents)) throw new Error(UNINSTALL_GESTURE);
    if (!(await this.confirm("remove", ref, record))) throw new Error(`Extension ${record.id} uninstall canceled by user.`);
    if (this.service.records.get(record.id)) await this.service.app.removeExtension(record.id);
  }

  private confirm(kind: "enable" | "disable" | "remove", ref: TabRef, record: StoredExtension): Promise<boolean> {
    return Promise.resolve(
      this.service.app.prompt({ kind, extensionId: record.id, windowId: ref.window.key, name: record.name, icon: iconOf(record), warnings: [] }),
    );
  }

  private info(record: StoredExtension): chrome.management.ExtensionInfo | null {
    return this.service.manager.describe(record);
  }

  private snapshot(): Map<string, boolean> {
    return new Map(this.service.records.list().map((record) => [record.id, record.enabled]));
  }

  private storeContents(): WebContents[] {
    return this.service
      .allTabs()
      .map(({ tab }) => this.service.contentsOf(tab))
      .filter((contents): contents is WebContents => {
        if (!contents) return false;
        try {
          return new URL(contents.getURL()).origin === WEBSTORE_ORIGIN;
        } catch {
          return false;
        }
      });
  }

  private announceChanges() {
    const next = this.snapshot();
    const previous = this.lastState;
    this.lastState = next;
    const events: [string, unknown[]][] = [];
    for (const [id, enabled] of next) {
      const record = this.service.records.get(id);
      if (!record) continue;
      if (!previous.has(id)) events.push(["management.onInstalled", [this.info(record)]]);
      else if (previous.get(id) !== enabled) {
        events.push([enabled ? "management.onEnabled" : "management.onDisabled", [this.info(record)]]);
      }
    }
    for (const id of previous.keys()) if (!next.has(id)) events.push(["management.onUninstalled", [id]]);
    if (events.length === 0) return;
    for (const contents of this.storeContents()) {
      for (const [name, args] of events) contents.mainFrame.send("pixel-webstore:event", name, args);
    }
  }
}

function iconOf(record: StoredExtension): string | null {
  try {
    return extensionIcon({ path: record.path, manifest: asManifest(readManifestFile(record.path)) }, 48);
  } catch {
    return null;
  }
}
