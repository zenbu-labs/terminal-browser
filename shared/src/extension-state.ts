import path from "node:path";

import type { ExtensionRecord, ExtensionState } from "@zenbu-labs/pixel/extensions";

import { store } from "./client";
import { EXTENSIONS_DIR } from "./paths";

export const extensionState: ExtensionState = {
  list() {
    const rows = store().sqlite.prepare("SELECT record FROM extensions ORDER BY rowid").all() as { record: string }[];
    return rows.map((row) => JSON.parse(row.record) as ExtensionRecord);
  },
  save(record) {
    store()
      .sqlite.prepare("INSERT INTO extensions (id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record")
      .run(record.id, JSON.stringify(record));
  },
  remove(id) {
    store().sqlite.prepare("DELETE FROM extensions WHERE id = ?").run(id);
  },
  directory: (id, version) => path.join(EXTENSIONS_DIR, id, `${version}_0`),
};
