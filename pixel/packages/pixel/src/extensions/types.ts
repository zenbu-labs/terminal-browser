import type { RequestedPermissions } from "./manifest";

export type TabId = string | number;
export type WindowId = string | number;
export type Permissions = RequestedPermissions;
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type ExtensionSource = "store" | "file" | "unpacked";
export type DisabledReason = "user" | "permissions" | "error";

export interface ExtensionRecord {
  id: string;
  path: string;
  version: string;
  source: ExtensionSource;
  enabled: boolean;
  acceptedPermissions: Permissions;
  shortcuts: Record<string, string>;
  allowUserScripts: boolean;
  allowFileAccess: boolean;
  internal: Json;
}

export interface ExtensionState {
  list(): ExtensionRecord[];
  save(record: ExtensionRecord): void;
  remove(id: string): void;
  directory(id: string, version: string): string;
}

export interface TabRequest {
  url: string | null;
  active: boolean;
  windowId: WindowId | null;
  index?: number;
  openerTabId?: TabId;
  extensionId: string;
}

export interface ExtensionTabs {
  create(request: TabRequest): TabId | Promise<TabId>;
  close(id: TabId): void;
  activate(id: TabId): void;
  move(id: TabId, index: number): void;
}

export interface WindowRequest {
  type: "normal" | "popup";
  url: string | null;
  focused: boolean;
  width?: number;
  height?: number;
  openerWindowId: WindowId | null;
  extensionId: string;
  extensionName: string;
  showsAddress: boolean;
}

export interface ExtensionWindows {
  create(request: WindowRequest): WindowId | Promise<WindowId>;
  close(id: WindowId): void;
  focus(id: WindowId): void;
  resize(id: WindowId, size: { width?: number; height?: number }): void;
}

export interface ExtensionPage {
  key: string;
  kind: "popup" | "sidePanel";
  extensionId: string;
  name: string;
  icon: string | null;
  url: string;
  tabId: TabId | null;
  windowId: WindowId;
}

export interface ExtensionNotification {
  extensionId: string;
  windowId: WindowId | null;
  title: string;
  message: string;
  sticky: boolean;
  button: { label: string; click(): void } | null;
}

export interface ExtensionUI {
  openPopup(popup: ExtensionPage): void;
  closePopup(popup: ExtensionPage): void;
  openSidePanel(panel: ExtensionPage): void;
  closeSidePanel(panel: ExtensionPage): void;
  notify(notification: ExtensionNotification): void;
}

export interface PromptRequest {
  kind: "install" | "update" | "permissions" | "enable" | "disable" | "remove";
  extensionId: string;
  windowId: WindowId | null;
  name: string;
  version: string;
  source: ExtensionSource;
  icon: string | null;
  warnings: string[];
}

export interface SearchRequest {
  text: string;
  tabId: TabId | null;
  windowId: WindowId | null;
  newTab: boolean;
}

export interface ExtensionsOptions {
  state: ExtensionState;
  partition?: string;
  prompt?(request: PromptRequest): Promise<boolean>;
  tabs?: ExtensionTabs;
  windows?: ExtensionWindows;
  ui?: ExtensionUI;
  search?(request: SearchRequest): void;
  topSites?(): { url: string; title: string }[] | Promise<{ url: string; title: string }[]>;
  clearHistory?(since: number): void;
  openUrl?(url: string): string | null;
  privacyDefault?(key: string): boolean | undefined;
  webStore?: { name: string };
  nativeMessaging?: boolean | { directories: string[] };
  systemNotifications?: boolean;
  autoUpdate?: boolean;
  reservedShortcuts?: string[];
  onError?(extensionId: string, message: string): void;
}

export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  source: ExtensionSource;
  path: string;
  enabled: boolean;
  loaded: boolean;
  disabledReason: DisabledReason | null;
  onToolbar: boolean;
  icon: string | null;
  optionsUrl: string | null;
  homepageUrl: string | null;
  permissions: string[];
  hosts: string[];
  warnings: string[];
  loadError: string | null;
  errors: string[];
  collectErrors: boolean;
  userScripts: { requested: boolean; allowed: boolean };
}

export interface InstallResult {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
}

export interface InstallOptions {
  windowId?: WindowId | null;
  enabled?: boolean;
  acceptedPermissions?: Permissions;
  verify?(id: string): Promise<void>;
}

export interface UpdateResult {
  id: string;
  name: string;
  previousVersion: string;
  version: string;
  status: "updated" | "needs_permission" | "failed";
  error?: string;
}

export type Rgba = [number, number, number, number];

export interface ExtensionAction {
  id: string;
  name: string;
  title: string;
  icon: string | null;
  badge: { text: string; background: Rgba; color: Rgba } | null;
  enabled: boolean;
  onToolbar: boolean;
  hasPopup: boolean;
  sidePanel: "open" | "closed" | null;
  click(): void;
  toggleSidePanel(): void;
}

export interface ExtensionMenuItem {
  key: string;
  extensionId: string;
  title: string;
  type: "normal" | "checkbox" | "radio" | "separator";
  checked: boolean;
  enabled: boolean;
  icon: string | null;
  children: ExtensionMenuItem[];
  click(): void;
}

export interface ExtensionCommand {
  name: string;
  description: string;
  shortcut: string;
}

export interface ViewTab {
  id: TabId;
  windowId: WindowId;
  index: number;
  active: boolean;
  openerTabId?: TabId;
}
