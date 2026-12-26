import type {
  EngineKeyEvent,
  ExtensionAction,
  ExtensionMenuItem,
  ExtensionNotification,
  ExtensionPage,
  Extensions,
  PromptRequest,
  TabId,
  ViewTab,
  WindowId,
  WindowRequest,
} from "@zenbu-labs/pixel";

import { listStep } from "shared";

import { addWindow, browserExtensions, removeWindow, windowFocused } from "../extensions";
import type { ExtensionsView, PopupWindowView } from "../ui/extension-types";
import type { PageMenuItem } from "../ui/types";
import { tabHandle } from "./tabs";
import type { Tab, TabManager } from "./tabs";

export const EXTENSIONS_PAGE = "terminal-browser://extensions";

export const PROMPT_ARMING_MS = 500;

// fixme: placeholder copy
const ACTION_MENU = {
  pin: "Pin",
  unpin: "Unpin",
  options: "Options",
  manage: "Manage extension",
  remove: "Remove",
  manageAll: "Manage extensions",
  openSidePanel: "Open side panel",
  closeSidePanel: "Close side panel",
  importAll: "Import extensions…",
};

// fixme: placeholder copy
const NEEDS_APPROVAL = "Needs approval";

const ACTION_ITEM = "action:";
const RUN_ITEM = "run:";
const MANAGE_ITEM = "manage-extensions";
const MENU_ITEM = "ext:";
const IMPORT_ITEM = "import-extensions";
const APPROVE_ITEM = "approve:";

function separator(id: string): PageMenuItem {
  return { id, label: "", enabled: false, shortcut: "", separator: true };
}

type ExtensionPrompt = Pick<PromptRequest, "kind" | "extensionId" | "name" | "icon" | "warnings">;

interface PromptState extends ExtensionPrompt {
  key: number;
  resolve(accepted: boolean): void;
}

export interface SessionHooks {
  tabs: TabManager;
  attached(): boolean;
  openTab(url: string | null, options: { active: boolean; openerId: number | null }): Tab;
  closeTab(id: number): void;
  activate(): void;
  blurPage(): void;
  openPage(url: string): void;
  notify(notification: ExtensionNotification): void;
  requestRender(): void;
  layoutChanged(): void;
  windowToken: string | null;
  splitWindow(request: { url: string | null; token: string; focused: boolean }): Promise<boolean>;
  focusTerminalPane(): Promise<void>;
  closeWindow(): void;
}

export interface ExtensionMenuAction {
  id: string;
  label: string;
  run(): void;
}

export class SessionExtensions {
  readonly extensions: Extensions = browserExtensions();
  popup: ExtensionPage | null = null;
  popupWindows: PopupWindowView[] = [];
  sidePanel: ExtensionPage | null = null;
  prompts: PromptState[] = [];
  menuOpen = false;
  menuIndex = -1;
  readonly menuActions: ExtensionMenuAction[] = [
    { id: MANAGE_ITEM, label: ACTION_MENU.manageAll, run: () => this.openManager() },
    { id: IMPORT_ITEM, label: ACTION_MENU.importAll, run: () => this.openImporter() },
  ];
  private readonly stopListening: () => void;
  private readonly menuClicks = new Map<string, () => void>();
  private focusedPopupWindow: WindowId | null = null;
  private seq = 1;
  private promptShownAt = 0;
  private lastPromptInputAt = 0;
  private fullyShownPrompt: number | null = null;

  constructor(
    readonly id: string,
    private readonly hooks: SessionHooks,
  ) {
    this.stopListening = this.extensions.onChange(() => this.extensionsChanged());
    addWindow(this, hooks.windowToken);
  }

  private tabId(id: number): TabId {
    return `${this.id}:${id}`;
  }

  private tabOf(id: TabId | undefined): Tab | null {
    return this.hooks.tabs.all().find((tab) => this.tabId(tab.id) === id) ?? null;
  }

  private get activeTabId(): TabId | null {
    const { active } = this.hooks.tabs;
    return active ? this.tabId(active.id) : null;
  }

  viewTab(tab: Tab): ViewTab {
    const { tabs } = this.hooks;
    const index = tabs.all().indexOf(tab);
    return {
      id: this.tabId(tab.id),
      windowId: this.id,
      index: index < 0 ? tabs.count : index,
      active: tabs.active === tab,
      ...(tab.openerId === null ? {} : { openerTabId: this.tabId(tab.openerId) }),
    };
  }

  hasTab(id: TabId): boolean {
    return this.tabOf(id) !== null || this.hasPopupWindow(id);
  }

  tabOfContents(contentsId: number): Tab | null {
    return this.hooks.tabs.findByContents(contentsId);
  }

  openTab(url: string | null, options: { active: boolean; index?: number; openerTabId?: TabId }): TabId {
    const tab = this.hooks.openTab(url, { active: options.active, openerId: this.tabOf(options.openerTabId)?.id ?? null });
    if (options.index !== undefined) this.hooks.tabs.move(tab.id, options.index);
    if (options.active) this.activate();
    return this.tabId(tab.id);
  }

  openTabAfter(tab: Tab, url: string) {
    this.hooks.tabs.create(url, true, tab, tab.id);
  }

  load(id: TabId | null, url: string) {
    const tab = id === null ? this.hooks.tabs.active : this.tabOf(id);
    if (tab) tabHandle(tab)?.loadURL(url);
    else this.openTab(url, { active: true });
  }

  closeTab(id: TabId) {
    const tab = this.tabOf(id);
    if (tab) this.hooks.closeTab(tab.id);
    else this.closePopupWindow(id);
  }

  activateTab(id: TabId) {
    const tab = this.tabOf(id);
    if (tab) this.hooks.tabs.activate(tab.id);
  }

  moveTab(id: TabId, index: number) {
    const tab = this.tabOf(id);
    if (tab) this.hooks.tabs.move(tab.id, index);
  }

  splitWindow(request: { url: string | null; token: string; focused: boolean }): Promise<boolean> {
    if (request.focused) this.closeActionPopup();
    return this.hooks.splitWindow(request);
  }

  closeWindow() {
    this.hooks.closeWindow();
  }

  async focusWindow(id: WindowId) {
    if (this.hasPopupWindow(id)) this.focusPopupWindow(id);
    else this.activate();
    await this.hooks.focusTerminalPane();
  }

  private activate() {
    this.focusedPopupWindow = null;
    this.hooks.activate();
  }

  notify(notification: ExtensionNotification) {
    this.hooks.notify(notification);
  }

  toolbar(): ExtensionAction[] {
    return this.extensions.actions(this.activeTabId).sort((a, b) => a.name.localeCompare(b.name));
  }

  view(scale: number, onToolbar: boolean): ExtensionsView | null {
    const actions = this.toolbar();
    const prompt = this.prompts[0];
    const { popup, popupWindows, sidePanel } = this;
    if (actions.length === 0 && !prompt && !popup && popupWindows.length === 0 && !sidePanel) return null;
    return {
      extensions: this.extensions,
      actions,
      menuOpen: this.menuOpen,
      menuIndex: this.menuIndex,
      popup,
      popupWindows,
      sidePanel,
      prompt: prompt ? { key: prompt.key, kind: prompt.kind, name: prompt.name, icon: prompt.icon, warnings: prompt.warnings } : null,
      scale,
      onToolbar,
    };
  }

  private extensionsChanged() {
    if (this.menuOpen && this.toolbar().length === 0) this.menuOpen = false;
    this.hooks.requestRender();
  }

  clickAction(extensionId: string) {
    if (this.popup?.extensionId === extensionId) {
      this.closeActionPopup();
      return;
    }
    this.menuOpen = false;
    this.action(extensionId)?.click();
    this.hooks.requestRender();
  }

  private action(extensionId: string): ExtensionAction | null {
    return this.toolbar().find((action) => action.id === extensionId) ?? null;
  }

  setOnToolbar(extensionId: string, onToolbar: boolean) {
    this.extensions.setOnToolbar(extensionId, onToolbar);
  }

  toggleMenu(open = !this.menuOpen) {
    if (open && this.toolbar().length === 0) return;
    this.menuOpen = open;
    this.menuIndex = -1;
    if (open) this.closeActionPopup();
    this.hooks.requestRender();
  }

  hoverMenu(index: number) {
    if (this.menuIndex === index) return;
    this.menuIndex = index;
    this.hooks.requestRender();
  }

  openManager(extensionId?: string) {
    this.menuOpen = false;
    this.hooks.openPage(extensionId ? `${EXTENSIONS_PAGE}/?id=${extensionId}` : EXTENSIONS_PAGE);
    this.hooks.requestRender();
  }

  openImporter() {
    this.menuOpen = false;
    this.hooks.openPage(`${EXTENSIONS_PAGE}/import`);
    this.hooks.requestRender();
  }

  private openOptions(extensionId: string) {
    const url = this.extensions.get(extensionId)?.optionsUrl;
    if (url) this.hooks.openPage(url);
  }

  private async remove(extensionId: string) {
    const extension = this.extensions.get(extensionId);
    if (!extension) return;
    const { name, icon } = extension;
    if (await this.prompt({ kind: "remove", extensionId, name, icon, warnings: [] })) await this.extensions.remove(extensionId);
  }

  private requireTerminal(what: string) {
    // fixme: placeholder copy
    if (!this.hooks.attached()) throw new Error(`${what} need a terminal attached to this browser.`);
  }

  openPopup(popup: ExtensionPage) {
    // fixme: placeholder copy
    this.requireTerminal("Popups");
    this.menuOpen = false;
    this.popup = popup;
    this.hooks.blurPage();
    this.hooks.requestRender();
  }

  closePopup(key: string) {
    if (this.popup?.key === key) this.closeActionPopup();
  }

  closeActionPopup() {
    if (!this.popup) return;
    this.popup = null;
    this.hooks.activate();
    this.hooks.requestRender();
  }

  openPopupWindow({ url, width, height, focused, extensionId, extensionName, showsAddress }: WindowRequest): WindowId {
    // fixme: placeholder copy
    this.requireTerminal("Popup windows");
    const id = `${this.id}:popup:${this.seq++}`;
    this.popupWindows = [
      ...this.popupWindows,
      { id, url: url ?? "about:blank", width: width ?? null, height: height ?? null, focused, extensionId, extensionName, showsAddress },
    ];
    this.closeActionPopup();
    if (focused) {
      this.focusedPopupWindow = id;
      this.hooks.blurPage();
    }
    this.hooks.requestRender();
    return id;
  }

  hasPopupWindow(id: WindowId): boolean {
    return this.popupWindows.some((popup) => popup.id === id);
  }

  focusPopupWindow(id: WindowId | null) {
    if (this.focusedPopupWindow === id) return;
    this.focusedPopupWindow = id;
    this.popupWindows = this.popupWindows.map((popup) => ({ ...popup, focused: popup.id === id }));
    this.hooks.requestRender();
  }

  resizePopupWindow(id: WindowId, size: { width?: number; height?: number }) {
    this.popupWindows = this.popupWindows.map((popup) =>
      popup.id === id ? { ...popup, width: size.width ?? popup.width, height: size.height ?? popup.height } : popup,
    );
    this.hooks.requestRender();
  }

  closePopupWindow(id: WindowId): boolean {
    if (!this.hasPopupWindow(id)) return false;
    this.popupWindows = this.popupWindows.filter((popup) => popup.id !== id);
    if (this.focusedPopupWindow === id) this.activate();
    this.hooks.requestRender();
    return true;
  }

  openSidePanel(panel: ExtensionPage) {
    // fixme: placeholder copy
    this.requireTerminal("Side panels");
    this.menuOpen = false;
    this.popup = null;
    this.showSidePanel(panel);
  }

  closeSidePanel(key = this.sidePanel?.key) {
    if (!this.sidePanel || this.sidePanel.key !== key) return;
    this.showSidePanel(null);
    this.hooks.activate();
  }

  private showSidePanel(panel: ExtensionPage | null) {
    this.sidePanel = panel;
    this.hooks.layoutChanged();
    this.hooks.requestRender();
  }

  prompt(request: ExtensionPrompt): Promise<boolean> {
    if (!this.hooks.attached()) return Promise.resolve(false);
    return new Promise((resolve) => {
      if (this.prompts.length === 0) this.promptShownAt = Date.now();
      this.prompts.push({ ...request, key: this.seq++, resolve });
      this.menuOpen = false;
      this.closeActionPopup();
      this.hooks.blurPage();
      this.hooks.requestRender();
    });
  }

  private promptArmed(): boolean {
    const now = Date.now();
    const armed = now - this.promptShownAt >= PROMPT_ARMING_MS && now - this.lastPromptInputAt >= PROMPT_ARMING_MS;
    this.lastPromptInputAt = now;
    return armed;
  }

  promptFullyShown(key: number, shown: boolean) {
    this.fullyShownPrompt = shown ? key : this.fullyShownPrompt === key ? null : this.fullyShownPrompt;
  }

  answerPrompt(accepted: boolean) {
    if (accepted && !this.promptArmed()) return;
    const prompt = this.prompts.shift();
    prompt?.resolve(accepted);
    this.promptShownAt = Date.now();
    if (this.prompts.length === 0) this.hooks.activate();
    this.hooks.requestRender();
  }

  handleKey(event: EngineKeyEvent): boolean {
    if (this.prompts.length > 0) {
      if (event.key === "escape") this.answerPrompt(false);
      else if (event.key === "enter" && event.kind === "press" && this.fullyShownPrompt === this.prompts[0].key) this.answerPrompt(true);
      else this.lastPromptInputAt = Date.now();
      return true;
    }
    if (this.menuOpen) {
      const count = this.toolbar().length + 1;
      const step = listStep(event);
      if (event.key === "escape") this.toggleMenu(false);
      else if (step) this.hoverMenu(this.menuIndex < 0 ? (step > 0 ? 0 : count - 1) : (this.menuIndex + step + count) % count);
      else if (event.key === "enter" && this.menuIndex >= 0) this.pickMenu(this.menuIndex);
      return true;
    }
    return false;
  }

  closeOnEscape(event: EngineKeyEvent): boolean {
    if (event.key !== "escape") return false;
    if (this.popup) {
      this.closeActionPopup();
      return true;
    }
    if (this.focusedPopupWindow !== null) {
      this.closePopupWindow(this.focusedPopupWindow);
      return true;
    }
    return false;
  }

  pickMenu(index: number) {
    const action = this.toolbar()[index];
    if (action) this.clickAction(action.id);
    else this.openManager();
  }

  private pageMenu(items: ExtensionMenuItem[]): PageMenuItem[] {
    return items.map((item) => {
      const id = `${MENU_ITEM}${item.key}`;
      if (item.type === "separator") return separator(id);
      this.menuClicks.set(id, item.click);
      return {
        id,
        label: item.title,
        enabled: item.enabled,
        shortcut: "",
        checked: item.type === "checkbox" || item.type === "radio" ? item.checked : undefined,
        icon: item.icon ? { src: item.icon, name: item.title } : undefined,
        children: item.children.length > 0 ? this.pageMenu(item.children) : undefined,
      };
    });
  }

  async pageMenuItems(params: Electron.ContextMenuParams): Promise<PageMenuItem[]> {
    this.menuClicks.clear();
    const tab = this.activeTabId;
    return tab === null ? [] : this.pageMenu(await this.extensions.menuItems(tab, params));
  }

  async actionMenuItems(extensionId: string): Promise<PageMenuItem[]> {
    this.menuClicks.clear();
    const tab = this.activeTabId;
    const own = tab === null ? [] : this.pageMenu(await this.extensions.actionMenuItems(tab, extensionId));
    const action = this.action(extensionId);
    if (!action) return [];
    const item = (id: string, label: string): PageMenuItem => ({ id: `${ACTION_ITEM}${id}`, label, enabled: true, shortcut: "" });
    return [
      ...(own.length > 0 ? [...own, separator("action-separator")] : []),
      ...(action.sidePanel ? [item("side-panel", action.sidePanel === "open" ? ACTION_MENU.closeSidePanel : ACTION_MENU.openSidePanel)] : []),
      item(action.onToolbar ? "unpin" : "pin", action.onToolbar ? ACTION_MENU.unpin : ACTION_MENU.pin),
      ...(this.extensions.get(extensionId)?.optionsUrl ? [item("options", ACTION_MENU.options)] : []),
      item("manage", ACTION_MENU.manage),
      item("remove", ACTION_MENU.remove),
    ];
  }

  toolbarMenuItems(): PageMenuItem[] {
    const listed = this.toolbar().map(
      (action): PageMenuItem => ({
        id: `${RUN_ITEM}${action.id}`,
        label: action.name,
        enabled: action.enabled,
        shortcut: "",
        icon: { src: action.icon, name: action.name },
        badge: action.badge ? { text: action.badge.text.slice(0, 4), color: action.badge.background } : undefined,
      }),
    );
    const awaiting = this.extensions
      .list()
      .filter((extension) => extension.disabledReason === "permissions")
      .map(
        ({ id, name, icon }): PageMenuItem => ({
          id: `${APPROVE_ITEM}${id}`,
          label: name,
          enabled: true,
          shortcut: NEEDS_APPROVAL,
          icon: { src: icon, name },
        }),
      );
    listed.push(...awaiting);
    listed.sort((a, b) => a.label.localeCompare(b.label));
    const actions = this.menuActions.map(({ id, label }): PageMenuItem => ({ id, label, enabled: true, shortcut: "" }));
    return [...listed, ...(listed.length > 0 ? [separator("extensions-actions-separator")] : []), ...actions];
  }

  runMenuItem(id: string, extensionId?: string): boolean {
    if (id.startsWith(MENU_ITEM)) {
      this.menuClicks.get(id)?.();
      return true;
    }
    if (id.startsWith(RUN_ITEM)) {
      this.clickAction(id.slice(RUN_ITEM.length));
      return true;
    }
    if (id.startsWith(APPROVE_ITEM)) {
      void this.extensions.setEnabled(id.slice(APPROVE_ITEM.length), true, { windowId: this.id });
      return true;
    }
    const action = this.menuActions.find((entry) => entry.id === id);
    if (action) {
      action.run();
      return true;
    }
    if (!id.startsWith(ACTION_ITEM) || !extensionId) return false;
    switch (id.slice(ACTION_ITEM.length)) {
      case "pin":
        this.setOnToolbar(extensionId, true);
        break;
      case "unpin":
        this.setOnToolbar(extensionId, false);
        break;
      case "side-panel":
        this.action(extensionId)?.toggleSidePanel();
        break;
      case "options":
        this.openOptions(extensionId);
        break;
      case "manage":
        this.openManager(extensionId);
        break;
      case "remove":
        void this.remove(extensionId);
        break;
    }
    return true;
  }

  handleShortcut(event: EngineKeyEvent): boolean {
    return this.extensions.handleKey(event, this.activeTabId);
  }

  addressOf(tab: Tab): string | null {
    return this.extensions.addressOf(this.tabId(tab.id));
  }

  pagePointer() {
    this.focusPopupWindow(null);
    this.closeActionPopup();
  }

  tabActivated() {
    this.closeActionPopup();
  }

  terminalFocused() {
    windowFocused(this);
  }

  viewClosed() {
    this.dismissAll();
    this.closeSidePanel();
    this.hooks.requestRender();
  }

  dispose() {
    this.dismissAll();
    this.stopListening();
    removeWindow(this);
  }

  private dismissAll() {
    for (const prompt of this.prompts.splice(0)) prompt.resolve(false);
    this.menuOpen = false;
    this.popup = null;
    this.popupWindows = [];
    this.focusedPopupWindow = null;
  }
}
