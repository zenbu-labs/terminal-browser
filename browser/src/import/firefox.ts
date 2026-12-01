import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { hasTable } from "./chromium";
import { countSkip, ImportError } from "./cookie";
import type { SameSite, SourceCookie, SourceRead } from "./cookie";
import { checkReadable, openSqlite, sqliteFailure } from "./sqlite";

const MILLISECOND_EXPIRY_SCHEMA = 16;
const SAME_SITE_UNSET = 256;
const COPY_ATTEMPTS = 5;

interface Row {
  host: string;
  name: string;
  value: string;
  path: string;
  expires: number;
  created: number | null;
  last_access: number | null;
  is_secure: number;
  is_httponly: number;
  same_site: number;
  raw_same_site: number | null;
  origin_attributes: string;
}

function sameSite(row: Row, schema: number): SameSite {
  if (schema < 15 && row.same_site === 1 && row.raw_same_site === 0) return "unspecified";
  if (row.same_site === SAME_SITE_UNSET) return "unspecified";
  if (row.same_site === 0) return "no_restriction";
  if (row.same_site === 1) return "lax";
  if (row.same_site === 2) return "strict";
  return "unspecified";
}

// Firefox holds its cookie database exclusively while running and keeps recent writes in the
// -wal file, so read a copy of both, taken while neither file changed.
async function snapshot(file: string, dir: string): Promise<string> {
  checkReadable(file);
  const wal = `${file}-wal`;
  const copy = path.join(dir, "cookies.sqlite");
  const stamp = () =>
    [file, wal].map((part) => {
      try {
        const stat = fs.statSync(part);
        return `${stat.size}:${stat.mtimeMs}`;
      } catch {
        return "-";
      }
    }).join("|");
  for (let attempt = 0; attempt < COPY_ATTEMPTS; attempt++) {
    const before = stamp();
    fs.rmSync(`${copy}-wal`, { force: true });
    fs.copyFileSync(file, copy);
    if (fs.existsSync(wal)) fs.copyFileSync(wal, `${copy}-wal`);
    if (stamp() === before) return copy;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new ImportError("busy", file);
}

export async function readFirefoxCookies(file: string): Promise<SourceRead> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-browser-import-"));
  try {
    const db = openSqlite(await snapshot(file, dir), { readOnly: false });
    try {
      if (!hasTable(db, "moz_cookies")) return { cookies: [], skipped: {} };
      const schema = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
      const columns = new Set(
        (db.prepare("PRAGMA table_info(moz_cookies)").all() as { name: string }[]).map((column) => column.name),
      );
      const optional = (column: string, fallback: string) => (columns.has(column) ? column : fallback);
      const rows = db
        .prepare(
          `SELECT host, name, value, path,
            ${schema >= MILLISECOND_EXPIRY_SCHEMA ? "expiry / 1000" : "expiry"} AS expires,
            ${optional("creationTime", "NULL")} / 1000000 AS created,
            ${optional("lastAccessed", "NULL")} / 1000000 AS last_access,
            isSecure AS is_secure, isHttpOnly AS is_httponly,
            ${optional("sameSite", "256")} AS same_site, ${optional("rawSameSite", "NULL")} AS raw_same_site,
            COALESCE(${optional("originAttributes", "''")}, '') AS origin_attributes
          FROM moz_cookies`,
        )
        .all() as unknown as Row[];
      const skipped: SourceRead["skipped"] = {};
      const cookies: SourceCookie[] = [];
      for (const row of rows) {
        // Container tabs and partitioned third-party jars have no counterpart in one shared session.
        if (row.origin_attributes !== "") {
          countSkip(skipped, "partitioned");
          continue;
        }
        cookies.push({
          host: row.host.replace(/^\./, "").toLowerCase(),
          hostOnly: !row.host.startsWith("."),
          name: row.name,
          value: row.value,
          path: row.path,
          secure: row.is_secure === 1,
          httpOnly: row.is_httponly === 1,
          sameSite: sameSite(row, schema),
          expires: row.expires,
          created: row.created,
          lastAccess: row.last_access,
          partitioned: false,
        });
      }
      return { cookies, skipped };
    } catch (error) {
      throw sqliteFailure(error);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
