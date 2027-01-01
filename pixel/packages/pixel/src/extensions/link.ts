import type { WebViewState } from "../web/types";
import type { DescriptionRun } from "./omnibox-xml";
import type { ExtensionChange, Records, StoredExtension } from "./records";
import type {
  ExtensionCommand,
  ExtensionMenuItem,
  ExtensionPage,
  PromptRequest,
  Rgba,
  SearchRequest,
  TabId,
  TabRequest,
  ViewTab,
  WindowId,
  WindowRequest,
} from "./types";

export interface ActionFields {
  title: string;
  icon: string | null;
  popup: string;
  badgeText: string;
  badgeBackground: Rgba | null;
  badgeColor: Rgba | null;
  enabled: boolean;
}

export interface ActionSnapshot {
  name: string;
  fields: ActionFields;
  tabs: [TabId, ActionFields][];
  panel: boolean;
  panelTabs: [TabId, boolean][];
}

export interface Snapshot {
  loaded: string[];
  loadErrors: Record<string, string>;
  errors: Record<string, string[]>;
  actions: Record<string, ActionSnapshot>;
  tabs: [TabId, WindowId][];
  openPanels: [WindowId, string][];
  addresses: [TabId, string][];
  privacy: Record<string, boolean>;
}

export const EMPTY_SNAPSHOT: Snapshot = {
  loaded: [],
  loadErrors: {},
  errors: {},
  actions: {},
  tabs: [],
  openPanels: [],
  addresses: [],
  privacy: {},
};

export type MenuItemData = Omit<ExtensionMenuItem, "click" | "children"> & { children: MenuItemData[] };

export interface OmniboxRow {
  content: string;
  description: DescriptionRun[];
  deletable: boolean;
}

export interface NotificationData {
  key: string;
  extensionId: string;
  windowId: WindowId | null;
  title: string;
  message: string;
  sticky: boolean;
  button: string | null;
}

export interface BeginInstall {
  result: string;
  error?: string;
}

export interface EngineOptions {
  partition: string | null;
  storeName: string | null;
  nativeMessaging: { directories: string[] | null } | null;
  systemNotifications: boolean;
}

type Later<T> = T | Promise<T>;

export interface EngineCalls {
  ready(): Later<void>;
  records(records: StoredExtension[], received?: number): Later<void>;
  load(id: string, reason: "install" | "update" | null, previousVersion: string | null): Later<void>;
  unload(id: string): Later<void>;
  setEnabled(id: string, enabled: boolean): Later<void>;
  removed(id: string): Later<void>;
  refresh(): Later<void>;
  setUserScripts(id: string): Later<void>;
  clearErrors(id: string): Later<void>;
  clickAction(id: string, tabId: TabId): Later<void>;
  toggleSidePanel(id: string, tabId: TabId): Later<void>;
  closeSurface(key: string): Later<void>;
  menuItems(params: unknown, extensionId: string | null): Later<MenuItemData[]>;
  clickMenuItem(key: string, params: unknown, tabId: TabId | null): Later<void>;
  runCommand(id: string, name: string, tabId: TabId | null): Later<void>;
  omnibox(id: string, event: string, args: unknown[]): Later<void>;
  clickNotification(key: string): Later<void>;
  privacyDefaultChanged(key: string, value: boolean): Later<void>;
}

export interface AppCalls {
  changed(snapshot: Snapshot): void;
  updateRecord(id: string, change: ExtensionChange): void;
  error(id: string, message: string): void;
  surfaceChanged(key: string, state: SurfaceState): void;
  createTab(request: TabRequest): Later<TabId>;
  closeTab(id: TabId): Later<void>;
  activateTab(id: TabId): Later<void>;
  moveTab(id: TabId, index: number): Later<void>;
  createWindow(request: WindowRequest): Later<WindowId>;
  closeWindow(id: WindowId): Later<void>;
  focusWindow(id: WindowId): Later<void>;
  resizeWindow(id: WindowId, size: { width?: number; height?: number }): Later<void>;
  openPopup(page: ExtensionPage): Later<void>;
  closePopup(page: ExtensionPage): Later<void>;
  openSidePanel(page: ExtensionPage, focus: boolean): Later<void>;
  closeSidePanel(page: ExtensionPage): Later<void>;
  disposeSidePanel(key: string): Later<void>;
  notify(notification: NotificationData): Later<void>;
  prompt(request: Omit<PromptRequest, "version" | "source">): Later<boolean>;
  search(request: SearchRequest): Later<void>;
  commandsOf(id: string): Later<ExtensionCommand[]>;
  topSites(): Later<{ url: string; title: string }[]>;
  clearHistory(since: number): Later<void>;
  openUrl(url: string): Later<string | null>;
  privacyDefault(key: string): Later<boolean | undefined>;
  omniboxDefault(id: string, description: string): void;
  omniboxRows(id: string, requestId: number, rows: OmniboxRow[]): void;
  beginInstall(id: string, windowId: WindowId | null): Later<BeginInstall>;
  completeInstall(id: string): Later<void>;
  approve(id: string, windowId: WindowId | null): Later<boolean>;
  setEnabled(id: string, enabled: boolean): Later<boolean>;
  removeExtension(id: string): Later<void>;
}

export interface ViewPlace extends ViewTab {
  focused: boolean;
}

export type Placement = { kind: "tab"; tab: ViewPlace } | { kind: "surface"; key: string };

export interface AttachedView {
  ready: Promise<void>;
  place(placement: Placement): void;
  stateChanged(previous: WebViewState): void;
  resized(): void;
  rewrite(url: string): string;
}

export interface SurfaceState {
  width: number;
  height: number;
  hasContent: boolean;
}

export type StartEngine = (app: AppCalls, records: Records, options: EngineOptions) => EngineCalls;

export const ENGINE_METHODS = [
  "ready",
  "records",
  "load",
  "unload",
  "setEnabled",
  "removed",
  "refresh",
  "setUserScripts",
  "clearErrors",
  "clickAction",
  "toggleSidePanel",
  "closeSurface",
  "menuItems",
  "clickMenuItem",
  "runCommand",
  "omnibox",
  "clickNotification",
  "privacyDefaultChanged",
] as const satisfies readonly (keyof EngineCalls)[];

export const APP_METHODS = [
  "createTab",
  "closeTab",
  "activateTab",
  "moveTab",
  "createWindow",
  "closeWindow",
  "focusWindow",
  "resizeWindow",
  "openPopup",
  "closePopup",
  "openSidePanel",
  "closeSidePanel",
  "disposeSidePanel",
  "notify",
  "prompt",
  "search",
  "commandsOf",
  "topSites",
  "clearHistory",
  "openUrl",
  "privacyDefault",
  "beginInstall",
  "completeInstall",
  "approve",
  "setEnabled",
  "removeExtension",
] as const satisfies readonly (keyof AppCalls)[];

export const APP_NOTICES = ["changed", "updateRecord", "error", "surfaceChanged", "omniboxDefault", "omniboxRows"] as const satisfies readonly (keyof AppCalls)[];
