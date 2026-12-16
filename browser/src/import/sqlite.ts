import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { ImportError } from "./cookie";

const SQLITE_BUSY = 5;

export function checkReadable(file: string): void {
  try {
    fs.closeSync(fs.openSync(file, "r"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM") throw new ImportError("fullDiskAccess", file);
    throw new ImportError("unreadable", `${file}: ${code ?? String(error)}`);
  }
}

export function openSqlite(file: string, options: { readOnly: boolean }): DatabaseSync {
  checkReadable(file);
  try {
    return new DatabaseSync(file, { readOnly: options.readOnly, timeout: 3000 });
  } catch (error) {
    throw sqliteFailure(error);
  }
}

export function sqliteFailure(error: unknown): ImportError {
  if (error instanceof ImportError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ImportError((error as { errcode?: number }).errcode === SQLITE_BUSY ? "busy" : "unreadable", message);
}
