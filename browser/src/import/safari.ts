import fs from "node:fs";

import { ImportError } from "./cookie";
import type { SameSite, SourceCookie, SourceRead } from "./cookie";

const MAC_EPOCH_SECONDS = 978307200;
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_COOKIES = 100_000;
const PAGE_MAGIC = 0x00000100;
const SECURE = 0x1;
const HTTP_ONLY = 0x4;
const SAME_SITE_LAX = 0x8;
const SAME_SITE_STRICT = 0x18;

export async function readSafariCookies(file: string): Promise<SourceRead> {
  let data: Buffer;
  try {
    const stat = await fs.promises.stat(file);
    if (stat.size > MAX_FILE_BYTES) throw new ImportError("unreadable", `${file} is too large`);
    data = await fs.promises.readFile(file);
  } catch (error) {
    if (error instanceof ImportError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { cookies: [], skipped: {} };
    if (code === "EPERM") throw new ImportError("fullDiskAccess", file);
    throw new ImportError("unreadable", `${file}: ${code ?? String(error)}`);
  }
  return { cookies: parseBinaryCookies(data), skipped: {} };
}

// Layout: "cook", big-endian page count and page sizes, then pages whose headers and
// cookie records are little-endian. Every offset is checked against its enclosing block.
export function parseBinaryCookies(data: Buffer): SourceCookie[] {
  const fail = (why: string) => new ImportError("unreadable", `Safari cookie file is malformed (${why})`);
  if (data.length < 8 || data.toString("latin1", 0, 4) !== "cook") throw fail("magic");
  const pageCount = data.readUInt32BE(4);
  let cursor = 8 + pageCount * 4;
  if (cursor > data.length) throw fail("page table");
  const cookies: SourceCookie[] = [];
  for (let index = 0; index < pageCount; index++) {
    const size = data.readUInt32BE(8 + index * 4);
    if (cursor + size > data.length) throw fail("page size");
    const page = data.subarray(cursor, cursor + size);
    cursor += size;
    if (page.length < 8 || page.readUInt32BE(0) !== PAGE_MAGIC) throw fail("page header");
    const count = page.readUInt32LE(4);
    if (8 + count * 4 > page.length) throw fail("cookie table");
    for (let slot = 0; slot < count; slot++) {
      const offset = page.readUInt32LE(8 + slot * 4);
      if (offset + 56 > page.length) throw fail("cookie offset");
      const recordSize = page.readUInt32LE(offset);
      if (recordSize < 56 || offset + recordSize > page.length) throw fail("cookie size");
      cookies.push(parseRecord(page.subarray(offset, offset + recordSize), fail));
      if (cookies.length > MAX_COOKIES) throw fail("too many cookies");
    }
  }
  return cookies;
}

function parseRecord(record: Buffer, fail: (why: string) => Error): SourceCookie {
  const text = (at: number) => {
    const start = record.readUInt32LE(at);
    if (start < 56 || start >= record.length) throw fail("string offset");
    const end = record.indexOf(0, start);
    if (end < 0) throw fail("unterminated string");
    return record.toString("utf8", start, end);
  };
  const flags = record.readUInt32LE(8);
  const domain = text(16);
  const expiry = record.readDoubleLE(40);
  const creation = record.readDoubleLE(48);
  return {
    host: domain.replace(/^\./, "").toLowerCase(),
    hostOnly: !domain.startsWith("."),
    name: text(20),
    path: text(24),
    value: text(28),
    secure: (flags & SECURE) !== 0,
    httpOnly: (flags & HTTP_ONLY) !== 0,
    sameSite: sameSite(flags),
    expires: expiry > 0 ? Math.floor(expiry + MAC_EPOCH_SECONDS) : null,
    created: creation > 0 ? Math.floor(creation + MAC_EPOCH_SECONDS) : null,
    lastAccess: null,
    partitioned: false,
  };
}

// Safari's SameSite bits are undocumented; only Lax and Strict are read the same way by every
// parser we checked, so anything else stays unspecified instead of loosening to None.
function sameSite(flags: number): SameSite {
  if ((flags & SAME_SITE_STRICT) === SAME_SITE_STRICT) return "strict";
  if ((flags & SAME_SITE_LAX) !== 0) return "lax";
  return "unspecified";
}
