import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { countSkip, ImportError } from "./cookie";
import type { SameSite, SourceCookie, SourceRead } from "./cookie";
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

export function chromiumKey(password: Buffer): Buffer {
  return crypto.pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
}

export async function readChromiumCookies(file: string, password: () => Promise<Buffer>): Promise<SourceRead> {
  const { rows, version } = readRows(file);
  const skipped: SourceRead["skipped"] = {};
  const encrypted = rows.filter((row) => row.encrypted && row.encrypted.length > 0).length;
  const key = encrypted > 0 ? chromiumKey(await password()) : null;
  const cookies: SourceCookie[] = [];
  let decrypted = 0;
  for (const row of rows) {
    let value: string | null = row.value;
    if (row.encrypted && row.encrypted.length > 0) {
      value = decryptValue(Buffer.from(row.encrypted), key!, version >= HASHED_HOST_VERSION ? row.host_key : null);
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
  if (data.subarray(0, 3).toString("latin1") !== "v10") return null;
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
