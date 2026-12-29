import type { RefObject } from "react";
import type {
  DialogAnswer,
  DialogRequest,
  DescriptionRun,
  DialogType,
  DownloadProgress,
  DragEvent,
  Extensions,
  MediaCapture,
  OpenWindowDecision,
  PermissionCheck,
  PermissionCheckAnswer,
  PermissionRequest,
  PointerEvent,
  Page,
  ViewTab,
  WebViewHandle,
  WebViewState,
  ZoomDirection,
  Rgba,
} from "@zenbu-labs/pixel";
import type { RecordActions } from "../record/types";
import type { ImportFailure } from "../import";
import type { BrowsingDataKind } from "../session/browsing-data";
import type { IconName } from "./icons";
import type { ExtensionActions } from "./extension-types";

export interface ToastView {
  text: string;
  detail?: string;
  failed: boolean;
  alert: boolean;
  sticky: boolean;
  action?: { label: string; run(): void };
}

export type PermissionDecision = "allow" | "block" | "dismiss";

export interface PermissionPromptView {
  host: string | null;
  items: { icon: IconName; label: string }[];
}

export type DialogSource = { kind: "page" } | { kind: "site"; host: string } | { kind: "embedded"; host: string };

export interface DialogView {
  id: number;
  type: DialogType;
  source: DialogSource;
  message: string;
  text: string;
  reload: boolean;
}

export interface PaletteView {
  index: number;
  items: { id: string; label: string; shortcut: string }[];
}

export interface NewTabResult {
  text: string;
  favicon: string | null;
  icon: "search" | "file" | "history" | null;
}

export interface NewTabView {
  results: NewTabResult[];
  index: number;
  noTabs: boolean;
  earlyKeys: number;
  browsing: boolean;
  query: string;
  empty: string | null;
}

export interface TabRow {
  id: number;
  title: string;
  renaming: boolean;
  favicon: string | null;
  active: boolean;
  agentControlled: boolean;
  audible: boolean;
  muted: boolean;
  capturing: MediaCapture;
}

export interface DownloadView {
  name: string;
  percent: number | null;
  state: "progressing" | "done" | "failed";
}

export interface PageMenuItem {
  id: string;
  label: string;
  enabled: boolean;
  shortcut: string;
  checked?: boolean;
  separator?: boolean;
  children?: PageMenuItem[];
  badge?: { text: string; color: Rgba };
  icon?: { src: string | null; name: string };
}

export interface ClearDataView {
  checked: BrowsingDataKind[];
  clearing: boolean;
}

export interface ImportView {
  browsers: SettingChoiceView[];
  browser: string | null;
  profiles: SettingChoiceView[];
  profile: string | null;
  phase: ImportPhase;
  canStart: boolean;
  stop: "available" | "stopping" | null;
  logins: ImportLoginsView;
  extensions: ImportExtensionsView | null;
  failure: ImportFailure | "unknown" | null;
}

export type ImportPhase = "pick" | "running" | "finished";
export type ImportStep = "queued" | "working" | "done" | "off" | "skipped" | "approval" | "failed";
export type ImportBlocked = "unsupported" | "none" | "installed";

export interface ImportLoginsView {
  checked: boolean;
  blocked: ImportBlocked | null;
  step: ImportStep | null;
  sites: number;
}

export interface ImportExtensionsView {
  checked: boolean;
  blocked: ImportBlocked | null;
  open: boolean;
  selected: number;
  total: number;
  rows: ImportExtensionView[];
}

export interface ImportExtensionView {
  id: string;
  name: string;
  icon: string | null;
  checked: boolean;
  off: boolean;
  unpacked: boolean;
  blocked: "installed" | "not_on_store" | null;
  step: ImportStep | null;
  error: string | null;
}

export interface KeywordView {
  name: string;
  icon: string | null;
  rows: { runs: DescriptionRun[]; deletable: boolean }[];
  index: number;
}

export interface PageMenuView {
  x: number;
  y: number;
  zoom?: { percent: number; shortcut: string };
  cursor: number[];
  groups: PageMenuItem[][];
}

import type { SettingGroup } from "shared";

export type { SettingGroup };

export type SettingsSection = SettingGroup | "shortcuts";

export interface ShortcutRow {
  id: string;
  label: string;
  keys: string[];
  modified: boolean;
  conflicts: string[];
}

export interface SettingChoiceView {
  value: string;
  name: string;
  logo: string | null;
}

export type SettingRow = {
  key: string;
  group: SettingGroup;
  label: string;
  hint: string | null;
  modified: boolean;
} & (
  | { kind: "string"; value: string }
  | { kind: "toggle"; value: string; inverted: boolean }
  | { kind: "choice"; value: string; choices: SettingChoiceView[]; custom: boolean; unit: string | null }
);

export interface SettingsView {
  section: SettingsSection;
  query: string;
  recording: { id: string; label: string; keys: string } | null;
  shortcuts: ShortcutRow[];
  settings: SettingRow[];
  files: { settings: string; shortcuts: string };
  release: ReleaseView;
}

export interface ReleaseView {
  version: string;
  latest: string | null;
  upgrade: string;
}

export interface SettingsActions {
  close(): void;
  section(section: SettingsSection): void;
  query(text: string): void;
  recordShortcut(id: string): void;
  cancelRecording(): void;
  resetShortcut(id: string): void;
  unbindShortcut(id: string): void;
  set(key: string, value: string): void;
  draft(key: string, text: string): void;
  reset(key: string): void;
  reloadConfig(): void;
  copyAgentBrief(): void;
  copyPath(file: "settings" | "shortcuts"): void;
}

export interface ChromeActions {
  back(): void;
  forward(): void;
  reload(): void;
  urlEdit(): void;
  urlEditCancel(): void;
  urlSubmit(text: string): void;
  urlInput(text: string): void;
  keywordPick(index: number): void;
  keywordRemove(index: number): void;
  findChange(text: string): void;
  findNext(forward: boolean): void;
  findClose(): void;
  paletteQuery(text: string): void;
  paletteRun(index: number): void;
  paletteClose(): void;
  tabSwitch(id: number): void;
  tabClose(id: number): void;
  tabMove(id: number, index: number): void;
  tabNew(): void;
  tabMenu(): void;
  tabMute(id: number): void;
  tabContextMenu(id: number, x: number, y: number): void;
  tabRenameSubmit(id: number, title: string): void;
  grab(): void;
  newTabQuery(text: string): void;
  newTabSubmit(text: string): void;
  newTabPick(index: number): void;
  newTabCancel(): void;
  devtoolsDividerDrag(event: DragEvent): void;
  devtoolsAction(action: "close" | "dock-bottom" | "dock-right"): void;
  devtoolsDividerHover(hovering: boolean): void;
  pageMenuAction(id: string): void;
  pageMenuClose(): void;
  pageMenuZoom(direction: ZoomDirection): void;
  permissionDecide(decision: PermissionDecision): void;
  dialogAnswer(accepted: boolean, text?: string): void;
  dialogText(text: string): void;
  toastDismiss(): void;
  clearDataToggle(kind: BrowsingDataKind): void;
  clearDataConfirm(): void;
  clearDataCancel(): void;
  importPickBrowser(id: string): void;
  importPickProfile(id: string): void;
  importToggleLogins(): void;
  importToggleExtensions(): void;
  importToggleExtension(id: string): void;
  importToggleList(): void;
  importApprove(id: string): void;
  importStart(): void;
  importStop(): void;
  importRetryLogins(): void;
  importClose(): void;
  importOpenPrivacySettings(): void;
  settings: SettingsActions;
  extensions: ExtensionActions;
  profileStop(): void;
  record: RecordActions;
}

export interface ChromeLayout {
  width: number;
  height: number;
  toolbarHeight: number;
  toolbarRow: number;
  tabRow: boolean;
  recordBarHeight: number;
  contentHeight: number;
  page: { x: number; y: number; width: number; height: number };
  devtools: {
    x: number;
    y: number;
    width: number;
    height: number;
    dock: "bottom" | "right";
  } | null;
  sidePanel: { x: number; y: number; width: number; height: number } | null;
  rem: number;
  frame: number;
  stroke: number;
  radius: number;
}

export interface TabView {
  id: number;
  url: string;
  ref: RefObject<WebViewHandle | null>;
  page: Page | null;
  active: boolean;
  agentControlled: boolean;
  rect: ChromeLayout["page"];
  partition: string | null;
  proxy: string | null;
  preload: string | null;
  clipboardRead: boolean;
  extensions: Extensions | null;
  tab: ViewTab | null;
  transparent: boolean;
}

export interface TabActions {
  state(id: number, state: WebViewState): void;
  openWindow(id: number, details: Electron.HandlerDetails): OpenWindowDecision;
  contextMenu(id: number, params: Electron.ContextMenuParams): void;
  download(progress: DownloadProgress): void;
  pointer(id: number, event: PointerEvent): void;
  permissionRequest(id: number, request: PermissionRequest): Promise<boolean>;
  permissionCheck(check: PermissionCheck): PermissionCheckAnswer;
  dialog(id: number, request: DialogRequest): Promise<DialogAnswer>;
  closed(id: number): void;
}

export interface DevtoolsView {
  dock: "bottom" | "right";
  panel: string | null;
}
