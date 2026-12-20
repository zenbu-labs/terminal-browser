import { integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const instances = sqliteTable("instances", {
  key: text("key").primaryKey(),
  pid: integer("pid").notNull(),
  tty: text("tty"),
  socket: text("socket").notNull(),
  cdpPort: integer("cdp_port"),
  url: text("url").notNull().default(""),
  title: text("title").notNull().default(""),
  favicon: text("favicon"),
  loading: integer("loading", { mode: "boolean" }).notNull().default(false),
  canGoBack: integer("can_go_back", { mode: "boolean" }).notNull().default(false),
  canGoForward: integer("can_go_forward", { mode: "boolean" }).notNull().default(false),
  findMatches: text("find_matches", { mode: "json" }).$type<{
    active: number;
    total: number;
  } | null>(),
  zoom: real("zoom").notNull().default(1),
  tabs: text("tabs", { mode: "json" }).$type<unknown>(),
  viewport: text("viewport", { mode: "json" }).$type<{
    width: number;
    height: number;
  } | null>(),
  splitDir: text("split_dir", { enum: ["right", "left", "down", "up"] }),
  parentTty: text("parent_tty"),
  startedAt: integer("started_at").notNull(),
});

export const appState = sqliteTable("app_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const sitePermissions = sqliteTable(
  "site_permissions",
  {
    origin: text("origin").notNull(),
    embedder: text("embedder").notNull(),
    kind: text("kind").notNull(),
    allowed: integer("allowed", { mode: "boolean" }).notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.origin, table.embedder, table.kind] })],
);

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  devtoolsDock: text("devtools_dock", { enum: ["bottom", "right"] })
    .notNull()
    .default("bottom"),
  devtoolsFraction: real("devtools_fraction").notNull().default(0.4),
});

export type InstanceRow = typeof instances.$inferSelect;
export type NewInstanceRow = typeof instances.$inferInsert;
export type SettingsRow = typeof settings.$inferSelect;
export type SitePermissionRow = typeof sitePermissions.$inferSelect;
export type DevtoolsDock = SettingsRow["devtoolsDock"];

export const extensions = sqliteTable("extensions", {
  id: text("id").primaryKey(),
  path: text("path").notNull(),
  version: text("version").notNull(),
  name: text("name").notNull(),
  source: text("source", { enum: ["webstore", "unpacked", "crx"] }).notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  disabledReason: text("disabled_reason", { enum: ["user", "permissions_increase", "load_error"] }),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  grantedPermissions: text("granted_permissions", { mode: "json" }).$type<string[]>().notNull().default([]),
  grantedOrigins: text("granted_origins", { mode: "json" }).$type<string[]>().notNull().default([]),
  shortcuts: text("shortcuts", { mode: "json" }).$type<Record<string, string>>().notNull().default({}),
  installedAt: integer("installed_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  lastUpdateCheck: integer("last_update_check"),
  openPanelOnActionClick: integer("open_panel_on_action_click", { mode: "boolean" }).notNull().default(false),
});

export const extensionEvents = sqliteTable(
  "extension_events",
  {
    extensionId: text("extension_id").notNull(),
    event: text("event").notNull(),
  },
  (table) => [primaryKey({ columns: [table.extensionId, table.event] })],
);

export type ExtensionRow = typeof extensions.$inferSelect;
