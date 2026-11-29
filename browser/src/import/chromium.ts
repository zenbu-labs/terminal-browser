import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { countSkip, ImportError } from "./cookie";
import type { ImportFailure, SameSite, SourceCookie, SourceRead } from "./cookie";
import { openSqlite, sqliteFailure } from "./sqlite";

const WINDOWS_EPOCH_SECONDS = 11644473600;
const HASHED_HOST_VERSION = 24;
const IV = Buffer.alloc(16, " ");
const UTF8 = new TextDecoder("utf-8", { fatal: true });

interface Row {
  host_key: string;
  name: string;
  value: string;
  encrypted: Uint8Array | null;
  path: string;
  is_secure: number;
  is_httponly: number;
  samesite: number;
  session: number;
  expires: number;
  created: number;
  last_access: number | null;
  partition_key: string;
}

const SAME_SITE: Record<number, SameSite> = { 0: "no_restriction", 1: "lax", 2: "strict" };

export type KeyTag = "v10" | "v11";

export type KeyCandidates = (tag: KeyTag) => AsyncIterable<Buffer>;

export function chromiumKey(password: Buffer | string, iterations: number, salt = "saltysalt"): Buffer {
  return crypto.pbkdf2Sync(password, salt, iterations, 16, "sha1");
}

function tagOf(data: Uint8Array): KeyTag | null {
  const tag = Buffer.from(data.subarray(0, 3)).toString("latin1");
  return tag === "v10" || tag === "v11" ? tag : null;
}

// A denied or unreachable key store stops the import, since retrying can recover those cookies.
// A key that is gone for good only loses its own cookies, so the rest still import.
const RETRYABLE: ReadonlySet<ImportFailure> = new Set(["keyDenied", "keyUnavailable"]);

async function pickKeys(rows: Row[], version: number, candidates: KeyCandidates): Promise<Map<KeyTag, Buffer>> {
  const keys = new Map<KeyTag, Buffer>();
  let failure: ImportError | null = null;
  for (const tag of ["v10", "v11"] as const) {
    const tagged = rows.filter((row) => row.encrypted && row.encrypted.length > 0 && tagOf(row.encrypted) === tag);
    if (tagged.length === 0) continue;
    const sample = tagged.slice(0, 20);
    const hashed = (row: Row) => (version >= HASHED_HOST_VERSION ? row.host_key : null);
    try {
      for await (const key of candidates(tag)) {
        if (sample.some((row) => decryptValue(Buffer.from(row.encrypted!), key, hashed(row)) !== null)) {
          keys.set(tag, key);
          break;
        }
      }
    } catch (error) {
      if (!(error instanceof ImportError) || RETRYABLE.has(error.failure)) throw error;
      failure ??= error;
    }
  }
  if (keys.size === 0 && failure) throw failure;
  return keys;
}

export async function readChromiumCookies(file: string, candidates: KeyCandidates): Promise<SourceRead> {
  const { rows, version } = readRows(file);
  const skipped: SourceRead["skipped"] = {};
  const encrypted = rows.filter((row) => row.encrypted && row.encrypted.length > 0).length;
  const keys = await pickKeys(rows, version, candidates);
  const cookies: SourceCookie[] = [];
  let decrypted = 0;
  for (const row of rows) {
    let value: string | null = row.value;
    if (row.encrypted && row.encrypted.length > 0) {
      const key = keys.get(tagOf(row.encrypted) as KeyTag);
      value = key ? decryptValue(Buffer.from(row.encrypted), key, version >= HASHED_HOST_VERSION ? row.host_key : null) : null;
      if (value === null) {
        countSkip(skipped, "undecryptable");
        continue;
      }
      decrypted++;
    }
    const sessionOnly = row.session === 1;
    cookies.push({
      host: row.host_key.replace(/^\./, "").toLowerCase(),
      hostOnly: !row.host_key.startsWith("."),
      name: row.name,
      value,
      path: row.path,
      secure: row.is_secure === 1,
      httpOnly: row.is_httponly === 1,
      sameSite: SAME_SITE[row.samesite] ?? "unspecified",
      expires: sessionOnly ? null : row.expires,
      created: row.created,
      lastAccess: row.last_access,
      partitioned: row.partition_key !== "",
    });
  }
  if (encrypted > 0 && decrypted === 0) throw new ImportError("wrongKey");
  return { cookies, skipped };
}

export function decryptValue(data: Buffer, key: Buffer, hashedHost: string | null): string | null {
  if (tagOf(data) === null) return null;
  let plain: Buffer;
  try {
    const decipher = crypto.createDecipheriv("aes-128-cbc", key, IV);
    plain = Buffer.concat([decipher.update(data.subarray(3)), decipher.final()]);
  } catch {
    return null;
  }
  if (hashedHost !== null) {
    const expected = crypto.createHash("sha256").update(hashedHost, "utf8").digest();
    if (plain.length < expected.length || !plain.subarray(0, expected.length).equals(expected)) return null;
    plain = plain.subarray(expected.length);
  }
  try {
    return UTF8.decode(plain);
  } catch {
    return null;
  }
}

function readRows(file: string): { rows: Row[]; version: number } {
  const db = openSqlite(file, { readOnly: true });
  try {
    if (!hasTable(db, "cookies")) return { rows: [], version: 0 };
    const version = hasTable(db, "meta")
      ? Number((db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: unknown } | undefined)?.value ?? 0)
      : 0;
    const columns = new Set(
      (db.prepare("PRAGMA table_info(cookies)").all() as { name: string }[]).map((column) => column.name),
    );
    const optional = (column: string, fallback: string) => (columns.has(column) ? column : fallback);
    const persistent = [
      columns.has("has_expires") ? "has_expires = 0" : null,
      columns.has("is_persistent") ? "is_persistent = 0" : null,
      "expires_utc = 0",
    ].filter(Boolean);
    const rows = db
      .prepare(
        `SELECT host_key, name, value, CAST(encrypted_value AS BLOB) AS encrypted, path,
          is_secure, is_httponly, ${optional("samesite", "-1")} AS samesite,
          CASE WHEN ${persistent.join(" OR ")} THEN 1 ELSE 0 END AS session,
          CASE WHEN expires_utc = 0 THEN 0 ELSE expires_utc / 1000000 - ${WINDOWS_EPOCH_SECONDS} END AS expires,
          creation_utc / 1000000 - ${WINDOWS_EPOCH_SECONDS} AS created,
          ${columns.has("last_access_utc") ? `last_access_utc / 1000000 - ${WINDOWS_EPOCH_SECONDS}` : "NULL"} AS last_access,
          COALESCE(${optional("top_frame_site_key", "''")}, '') AS partition_key
        FROM cookies`,
      )
      .all() as unknown as Row[];
    return { rows, version };
  } catch (error) {
    throw sqliteFailure(error);
  } finally {
    db.close();
  }
}

export function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}
