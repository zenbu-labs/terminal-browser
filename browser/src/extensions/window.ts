import type { Tab, TabManager } from "../session/tabs";

// What the prompt component shows: install and update prompts list warnings, remove has none.
export interface ExtensionPrompt {
  kind: "install" | "permissions" | "update" | "remove";
  extensionId: string;
  name: string;
  icon: string | null;
  warnings: string[];
}

// What an extension needs from one terminal-browser pane. A pane is a Chrome
// "window": it owns a strip of tabs and draws the extension UI.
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
  prompt(request: ExtensionPrompt): Promise<boolean>;
  toast(message: string): void;
  notify(notification: NotificationToast): void;
}

// A chrome.notifications notification shown as a toast in the pane, when macOS can't show it.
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
