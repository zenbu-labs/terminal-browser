import type {
  DragEvent,
  ExtensionAction,
  ExtensionPage,
  Extensions,
  OpenWindowDecision,
  PromptRequest,
  WindowId,
} from "@zenbu-labs/pixel";

export interface PopupWindowView {
  id: WindowId;
  url: string;
  width: number | null;
  height: number | null;
  focused: boolean;
  extensionId: string;
  extensionName: string;
  showsAddress: boolean;
}

export interface ExtensionsView {
  extensions: Extensions;
  actions: ExtensionAction[];
  menuOpen: boolean;
  menuIndex: number;
  popup: ExtensionPage | null;
  popupWindows: PopupWindowView[];
  sidePanel: ExtensionPage | null;
  prompt: (Pick<PromptRequest, "kind" | "name" | "icon" | "warnings"> & { key: number }) | null;
  scale: number;
  onToolbar: boolean;
}

export interface ExtensionActions {
  click(extensionId: string): void;
  contextMenu(extensionId: string, x: number, y: number): void;
  setOnToolbar(extensionId: string, onToolbar: boolean): void;
  toggleMenu(): void;
  menuHover(index: number): void;
  openManager(): void;
  popupClose(): void;
  popupWindowClose(id: WindowId): void;
  popupWindowFocus(id: WindowId): void;
  sidePanelClose(): void;
  sidePanelDividerDrag(event: DragEvent): void;
  openWindow(details: Electron.HandlerDetails): OpenWindowDecision;
  answerPrompt(accepted: boolean): void;
  promptFullyShown(key: number, shown: boolean): void;
}
