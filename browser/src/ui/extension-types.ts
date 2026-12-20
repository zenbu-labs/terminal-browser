import type { WebContents } from "electron";
import type { OpenWindowDecision } from "@zenbu-labs/pixel";
import type { ToolbarAction } from "../extensions/action";
import type { ExtensionPrompt } from "../extensions/window";

export type { ToolbarAction };

export interface ExtensionPopupView {
  extensionId: string;
  url: string;
  key: number;
}

export interface ExtensionsView {
  actions: ToolbarAction[];
  menuOpen: boolean;
  menuIndex: number;
  popup: ExtensionPopupView | null;
  prompt: (Omit<ExtensionPrompt, "extensionId"> & { key: number }) | null;
  scale: number;
  onToolbar: boolean;
}

export interface ExtensionActions {
  click(extensionId: string): void;
  contextMenu(extensionId: string, x: number, y: number): void;
  setPinned(extensionId: string, pinned: boolean): void;
  toggleMenu(): void;
  menuHover(index: number): void;
  openManager(): void;
  popupMounted(contents: WebContents): void;
  popupClose(): void;
  openWindow(details: Electron.HandlerDetails): OpenWindowDecision;
  answerPrompt(accepted: boolean): void;
  promptFullyShown(key: number, shown: boolean): void;
}
