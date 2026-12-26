import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { DisabledReason, ExtensionRecord, ExtensionSource, ExtensionState, Json, Permissions } from "./types";

export interface StoredExtension {
  id: string;
  path: string;
  version: string;
  name: string;
  source: ExtensionSource;
  enabled: boolean;
  disabledReason: DisabledReason | null;
  acceptedPermissions: Permissions;
  allowUserScripts: boolean;
  allowFileAccess: boolean;
  shortcuts: Record<string, string>;
  onToolbar: boolean;
  grantedPermissions: string[];
  grantedOrigins: string[];
  events: string[];
  opensSidePanel: boolean;
  collectErrors: boolean;
  voices: unknown[] | null;
  uninstallUrl: string | null;
  announcedVersion: string | null;
  installedAt: number;
  updatedAt: number;
  lastUpdateCheck: number | null;
}

export type ExtensionChange = Partial<Omit<StoredExtension, "id">>;

export function fromRecord({ internal, ...record }: ExtensionRecord): StoredExtension {
  return { ...record, ...(internal as unknown as Omit<StoredExtension, keyof ExtensionRecord>) };
}

export function toRecord(stored: StoredExtension): ExtensionRecord {
  const { id, path: dir, version, source, enabled, acceptedPermissions, shortcuts, allowUserScripts, allowFileAccess, ...internal } = stored;
  return {
    id,
    path: dir,
    version,
    source,
    enabled,
    acceptedPermissions,
    shortcuts,
    allowUserScripts,
    allowFileAccess,
    internal: internal as unknown as Json,
  };
}

export interface Records {
  list(): StoredExtension[];
  get(id: string): StoredExtension | null;
  update(id: string, change: ExtensionChange): StoredExtension | null;
}

export class AppRecords implements Records {
  private readonly listeners = new Set<() => void>();

  constructor(private readonly state: ExtensionState) {}

  onWrite(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private wrote() {
    for (const listener of this.listeners) listener();
  }

  list(): StoredExtension[] {
    return this.state.list().map(fromRecord);
  }

  get(id: string): StoredExtension | null {
    return this.list().find((record) => record.id === id) ?? null;
  }

  save(record: StoredExtension) {
    this.state.save(toRecord(record));
    this.wrote();
  }

  update(id: string, change: ExtensionChange): StoredExtension | null {
    const current = this.get(id);
    if (!current) return null;
    const next = { ...current, ...change, id };
    this.save(next);
    return next;
  }

  remove(id: string) {
    this.state.remove(id);
    this.wrote();
  }

  directory(id: string, version: string): string {
    return this.state.directory(id, version);
  }
}

export class ReplicaRecords implements Records {
  private records: Map<string, StoredExtension>;
  private readonly unseen: { id: string; change: ExtensionChange }[] = [];
  private received = 0;

  constructor(
    records: StoredExtension[],
    private readonly send: (id: string, change: ExtensionChange) => void,
  ) {
    this.records = new Map(records.map((record) => [record.id, record]));
  }

  replace(records: StoredExtension[], received: number) {
    this.records = new Map(records.map((record) => [record.id, record]));
    this.unseen.splice(0, received - this.received);
    this.received = received;
    for (const { id, change } of this.unseen) {
      const current = this.records.get(id);
      if (current) this.records.set(id, { ...current, ...change });
    }
  }

  list(): StoredExtension[] {
    return [...this.records.values()];
  }

  get(id: string): StoredExtension | null {
    return this.records.get(id) ?? null;
  }

  update(id: string, change: ExtensionChange): StoredExtension | null {
    const current = this.records.get(id);
    if (!current) return null;
    const next = { ...current, ...change, id };
    this.records.set(id, next);
    this.unseen.push({ id, change });
    this.send(id, change);
    return next;
  }
}

export function extensionIdFromBytes(bytes: Buffer | string): string {
  const hex = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join("");
}

export function extensionIdForDirectory(dir: string, manifest: { key?: unknown }): string {
  if (typeof manifest.key === "string") return extensionIdFromBytes(Buffer.from(manifest.key, "base64"));
  return extensionIdFromBytes(path.resolve(dir));
}

export function isExtensionId(value: string): boolean {
  return /^[a-p]{32}$/.test(value);
}

export class ManifestError extends Error {}

export function readManifestFile(dir: string): Record<string, unknown> {
  const file = path.join(dir, "manifest.json");
  const text = fs.readFileSync(file, "utf8").replace(/^\ufeff/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    // fixme: placeholder copy
    throw new ManifestError(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  // fixme: placeholder copy
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ManifestError(`${file} is not a JSON object`);
  return translated(parsed as Record<string, unknown>, readerFor(dir));
}

export function checkManifest(manifest: Record<string, unknown>, file = "manifest.json", allowV2 = false): void {
  const version = manifest.manifest_version;
  // fixme: placeholder copy
  if (typeof manifest.name !== "string" || !manifest.name) throw new ManifestError(`${file} has no "name"`);
  if (typeof manifest.version !== "string" || !/^\d+(\.\d+){0,3}$/.test(manifest.version)) {
    // fixme: placeholder copy
    throw new ManifestError(`${file} has an invalid "version"`);
  }
  if (version === 2 && !allowV2) {
    // fixme: placeholder copy
    throw new ManifestError("This extension uses Manifest V2, which Chrome no longer supports");
  }
  if (version !== 3 && version !== 2) {
    // fixme: placeholder copy
    throw new ManifestError(`${file} has an unsupported "manifest_version"`);
  }
}

type ReadFile = (file: string) => Buffer | null;

function messagesOf(manifest: Record<string, unknown>, read: ReadFile): Map<string, string> {
  const locale = typeof manifest.default_locale === "string" ? manifest.default_locale : null;
  const bytes = locale && read(`_locales/${locale}/messages.json`);
  if (!bytes) return new Map();
  try {
    const messages = JSON.parse(bytes.toString("utf8").replace(/^\ufeff/, "")) as Record<string, { message?: string }>;
    return new Map(Object.entries(messages).map(([key, entry]) => [key.toLowerCase(), entry?.message ?? ""]));
  } catch {
    return new Map();
  }
}

function translated(manifest: Record<string, unknown>, read: ReadFile): Record<string, unknown> {
  let messages: Map<string, string> | null = null;
  const text = (value: string) =>
    value.replace(/__MSG_([\w@]+)__/g, (placeholder, key: string) => {
      messages ??= messagesOf(manifest, read);
      return messages.get(key.toLowerCase()) || placeholder;
    });
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry)]));
    return value;
  };
  return visit(manifest) as Record<string, unknown>;
}

export function displayName(manifest: Record<string, unknown>, read: ReadFile): string {
  return String(translated({ name: manifest.name ?? "", default_locale: manifest.default_locale }, read).name);
}

function readerFor(dir: string): ReadFile {
  return (file) => {
    try {
      return fs.readFileSync(path.join(dir, file));
    } catch {
      return null;
    }
  };
}

export function directoryDisplayName(dir: string, manifest: Record<string, unknown>): string {
  return displayName(manifest, readerFor(dir));
}
