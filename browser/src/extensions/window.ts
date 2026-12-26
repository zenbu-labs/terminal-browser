import type { WebContents } from "electron";

import type { Tab, TabManager } from "../session/tabs";

export interface ExtensionPrompt {
  kind: "install" | "permissions" | "update" | "remove";
  extensionId: string;
  name: string;
  icon: string | null;
  warnings: string[];
}

export interface PopupWindowRequest {
  windowId: number;
  extensionId: string;
  url: string;
  width: number | null;
  height: number | null;
  showsLocation: boolean;
}

export const DEFAULT_POPUP_WINDOW_SIZE = { width: 420, height: 560 };

export interface PopupWindowChange {
  width?: number;
  height?: number;
  focused?: boolean;
}

export interface WindowHost {
  readonly tabs: TabManager;
  focused(): boolean;
  size(): { width: number; height: number };
  resolveUrl(url: string): string;
  closeTab(id: number): void;
  activate(): void;
  extensionsChanged(): void;
  openActionPopup(extensionId: string, url: string): void;
  closeActionPopup(extensionId?: string): void;
  openPopupWindow(request: PopupWindowRequest): Promise<WebContents>;
  closePopupWindow(windowId: number): void;
  popupWindowBounds(windowId: number): { width: number; height: number } | null;
  updatePopupWindow(windowId: number, change: PopupWindowChange): void;
  openPane(request: { url: string | null; token: string; focused: boolean }): Promise<boolean>;
  focusPane(): Promise<void>;
  closePane(): void;
  sidePanelsChanged(focus: boolean): void;
  prompt(request: ExtensionPrompt): Promise<boolean>;
  toast(message: string): void;
  notify(notification: NotificationToast): void;
}

export interface NotificationToast {
  title: string;
  message: string;
  sticky: boolean;
  button: { label: string; run(): void } | null;
}

export interface ExtensionWindow {
  readonly id: number;
  readonly host: WindowHost;
}

export type TabRef = { window: ExtensionWindow; tab: Tab };
