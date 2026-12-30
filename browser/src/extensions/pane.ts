import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { app, session as electronSession } from "electron";
import type { ExtensionRecord } from "@zenbu-labs/pixel";

import { copyCookies } from "../import/apply";
import { servePagesIn } from "../pages/scheme";
import { browsingSession } from "../session/browsing-data";
import { ExtensionScope } from "./index";

const PREFIX = "pane-";

export interface PaneExtensions {
  scope: ExtensionScope;
  partition: string;
  handOver(): Promise<void>;
  dispose(): Promise<void>;
}

function memoryState() {
  const records = new Map<string, ExtensionRecord>();
  return {
    list: () => [...records.values()],
    save: (record: ExtensionRecord) => void records.set(record.id, record),
    remove: (id: string) => void records.delete(id),
    directory: (id: string, version: string) => path.join(os.tmpdir(), `terminal-browser-${id}-${version}`),
  };
}

export function removeOldPanes(kept: Set<string | null>) {
  const partitions = path.join(app.getPath("userData"), "Partitions");
  for (const name of fs.existsSync(partitions) ? fs.readdirSync(partitions) : []) {
    if (name.startsWith(PREFIX) && !kept.has(name)) fs.rmSync(path.join(partitions, name), { recursive: true, force: true });
  }
}

export async function openPaneExtensions(directories: string[], reopened: string | null): Promise<PaneExtensions> {
  const partition = reopened ?? `${PREFIX}${randomUUID()}`;
  const session = browsingSession(partition);
  servePagesIn(session);
  const scope = new ExtensionScope(partition, { state: memoryState(), autoUpdate: false });
  const { extensions } = scope;
  let disposed: Promise<void> | null = null;
  const dispose = () => (disposed ??= remove());
  const handOver = () => (disposed ??= session.cookies.flushStore());
  const remove = async () => {
    for (const { id } of extensions.list()) await extensions.setEnabled(id, false).catch(() => {});
    await session.clearStorageData().catch(() => {});
    await session.clearCache().catch(() => {});
    if (session.storagePath) await fs.promises.rm(session.storagePath, { recursive: true, force: true }).catch(() => {});
  };
  try {
    if (!reopened) await copyCookies(electronSession.defaultSession, session);
    await extensions.ready();
    for (const directory of directories) await extensions.loadUnpacked(directory);
    return { scope, partition, handOver, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
