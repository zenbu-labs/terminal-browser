import type { WebContents } from "electron";
import type { EngineKeyEvent } from "@zenbu-labs/pixel";

import { listStep } from "shared";

import { extensionService } from "../extensions/service";
import type { ExtensionService } from "../extensions/service";
import type { ToolbarAction } from "../extensions/action";
import { extensionIcon } from "../extensions/action";
import { optionsPage } from "../extensions/manifest";
import type { ExtensionMenuItem, MenuContext } from "../extensions/menus";
import type { ExtensionPrompt, ExtensionWindow, WindowHost } from "../extensions/window";
import type { ExtensionsView } from "../ui/extension-types";
import type { PageMenuItem } from "../ui/types";
import type { TabManager } from "./tabs";

export const EXTENSIONS_PAGE = "terminal-browser://extensions";

// Enter and clicks on a prompt are ignored until it has been on screen this long.
export const PROMPT_ARMING_MS = 500;

// fixme: placeholder copy
const ACTION_MENU = {
  pin: "Pin",
  unpin: "Unpin",
  options: "Options",
  manage: "Manage extension",
  remove: "Remove",
  manageAll: "Manage extensions",
};

const ACTION_ITEM = "action:";
const RUN_ITEM = "run:";
const MANAGE_ITEM = "manage-extensions";
const MENU_ITEM = "ext:";

function separator(id: string): PageMenuItem {
  return { id, label: "", enabled: false, shortcut: "", separator: true };
}

function toPageMenu(items: ExtensionMenuItem[]): PageMenuItem[] {
  return items.map((item) =>
    item.type === "separator"
      ? separator(`${MENU_ITEM}${item.key}`)
      : {
          id: `${MENU_ITEM}${item.key}`,
          label: item.title,
          enabled: item.enabled,
          shortcut: "",
          checked: item.type === "checkbox" || item.type === "radio" ? item.checked : undefined,
          icon: item.icon ? { src: item.icon, name: item.title } : undefined,
          children: item.children.length > 0 ? toPageMenu(item.children) : undefined,
        },
  );
}

export interface ActionPopupState {
  extensionId: string;
  url: string;
  key: number;
}

export interface PromptState extends ExtensionPrompt {
  key: number;
  resolve(accepted: boolean): void;
}

export interface PaneHooks {
  tabs: TabManager;
  focused(): boolean;
  size(): { width: number; height: number };
  resolveUrl(url: string): string;
  closeTab(id: number): void;
  activate(): void;
  blurPage(): void;
  openPage(url: string): void;
  toast(message: string): void;
  requestRender(): void;
}

// A row under the extensions in the … menu's Extensions submenu. Later features add rows here.
export interface ExtensionMenuAction {
  id: string;
  label: string;
  run(): void;
}

// The extension UI owned by one pane: which popup and prompts are open. Chrome draws them from this state.
export class PaneExtensions implements WindowHost {
  readonly window: ExtensionWindow;
  readonly service: ExtensionService;
  popup: ActionPopupState | null = null;
  prompts: PromptState[] = [];
  menuOpen = false;
  menuIndex = -1;
  readonly menuActions: ExtensionMenuAction[] = [
    { id: MANAGE_ITEM, label: ACTION_MENU.manageAll, run: () => this.openManager() },
  ];
  private seq = 1;
  private promptShownAt = 0;
  private lastPromptInputAt = 0;
  private fullyShownPrompt: number | null = null;

  constructor(private readonly hooks: PaneHooks) {
    this.service = extensionService();
    this.window = this.service.addWindow(this);
  }

  get tabs(): TabManager {
    return this.hooks.tabs;
  }

  focused(): boolean {
    return this.hooks.focused();
  }

  size() {
    return this.hooks.size();
  }

  resolveUrl(url: string): string {
    return this.hooks.resolveUrl(url);
  }

  closeTab(id: number) {
    this.hooks.closeTab(id);
  }

  activate() {
    this.hooks.activate();
  }

  toast(message: string) {
    this.hooks.toast(message);
  }

  toolbar(): ToolbarAction[] {
    return this.service.actions.toolbar(this.window).sort((a, b) => a.name.localeCompare(b.name));
  }

  view(scale: number, onToolbar: boolean): ExtensionsView | null {
    const actions = this.toolbar();
    const prompt = this.prompts[0];
    if (actions.length === 0 && !prompt && !this.popup) return null;
    return {
      actions,
      menuOpen: this.menuOpen,
      menuIndex: this.menuIndex,
      popup: this.popup,
      prompt: prompt ? { key: prompt.key, kind: prompt.kind, name: prompt.name, icon: prompt.icon, warnings: prompt.warnings } : null,
      scale,
      onToolbar,
    };
  }

  extensionsChanged() {
    if (this.menuOpen && this.toolbar().length === 0) this.menuOpen = false;
    if (this.popup && !this.service.get(this.popup.extensionId)) this.closeActionPopup();
    this.hooks.requestRender();
  }

  clickAction(extensionId: string) {
    if (this.popup?.extensionId === extensionId) {
      this.closeActionPopup();
      return;
    }
    this.menuOpen = false;
    this.runAction(extensionId);
    this.hooks.requestRender();
  }

  runAction(extensionId: string) {
    this.service.actions.activate(this.window, extensionId);
  }

  setPinned(extensionId: string, pinned: boolean) {
    this.service.actions.setPinned(extensionId, pinned);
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

  optionsUrl(extensionId: string): string | null {
    const extension = this.service.get(extensionId);
    const page = extension ? optionsPage(extension.manifest) : null;
    return extension && page ? extension.url(page) : null;
  }

  openOptions(extensionId: string) {
    const url = this.optionsUrl(extensionId);
    if (url) this.hooks.openPage(url);
  }

  async remove(extensionId: string) {
    const extension = this.service.get(extensionId);
    if (!extension) return;
    const confirmed = await this.prompt({
      kind: "remove",
      extensionId,
      name: extension.name,
      icon: extensionIcon(extension, 48),
      warnings: [],
    });
    if (confirmed) await this.service.manager.remove(extensionId).catch((error: unknown) => this.toast(String(error)));
  }

  openActionPopup(extensionId: string, url: string) {
    this.menuOpen = false;
    this.popup = { extensionId, url, key: this.seq++ };
    this.hooks.blurPage();
    this.hooks.requestRender();
  }

  closeActionPopup(extensionId?: string) {
    if (!this.popup || (extensionId && this.popup.extensionId !== extensionId)) return;
    this.popup = null;
    this.hooks.activate();
    this.hooks.requestRender();
  }

  popupMounted(contents: WebContents) {
    if (!this.popup) return;
    this.service.registerSurface(contents, this.window, "action-popup", this.popup.extensionId);
  }

  boundsChanged() {
    this.service.windowBoundsChanged(this.window);
  }

  prompt(request: ExtensionPrompt): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.prompts.length === 0) this.promptShownAt = Date.now();
      this.prompts.push({ ...request, key: this.seq++, resolve });
      this.menuOpen = false;
      this.closeActionPopup();
      this.hooks.blurPage();
      this.hooks.requestRender();
    });
  }

  // Accepting only counts once the prompt has been up for a moment and the
  // input isn't part of a quick run of keys or clicks that began before it.
  private promptArmed(): boolean {
    const now = Date.now();
    const armed = now - this.promptShownAt >= PROMPT_ARMING_MS && now - this.lastPromptInputAt >= PROMPT_ARMING_MS;
    this.lastPromptInputAt = now;
    return armed;
  }

  // Enter only accepts a prompt whose text and buttons are all on screen.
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

  // Keys the extension UI takes before the page sees them; true means handled.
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

  // Escape closes the action popup; true means handled.
  closeOnEscape(event: EngineKeyEvent): boolean {
    if (event.key !== "escape" || !this.popup) return false;
    this.closeActionPopup();
    return true;
  }

  pickMenu(index: number) {
    const action = this.toolbar()[index];
    if (action) this.clickAction(action.extensionId);
    else this.openManager();
  }

  // chrome.contextMenus items for a right-click on the page.
  pageMenuItems(params: Electron.ContextMenuParams): PageMenuItem[] {
    return this.menuItems(params, "page");
  }

  private menuItems(params: Electron.ContextMenuParams | null, context: MenuContext, extensionId?: string): PageMenuItem[] {
    try {
      return toPageMenu(this.service.menus.items(this.window, params, context, extensionId));
    } catch {
      return [];
    }
  }

  // The menu for a right-click on an extension's toolbar icon.
  actionMenuItems(extensionId: string): PageMenuItem[] {
    const action = this.toolbar().find((entry) => entry.extensionId === extensionId);
    if (!action) return [];
    const own = this.menuItems(null, "action", extensionId);
    const item = (id: string, label: string): PageMenuItem => ({ id: `${ACTION_ITEM}${id}`, label, enabled: true, shortcut: "" });
    return [
      ...(own.length > 0 ? [...own, separator("action-separator")] : []),
      item(action.pinned ? "unpin" : "pin", action.pinned ? ACTION_MENU.unpin : ACTION_MENU.pin),
      ...(this.optionsUrl(extensionId) ? [item("options", ACTION_MENU.options)] : []),
      item("manage", ACTION_MENU.manage),
      item("remove", ACTION_MENU.remove),
    ];
  }

  // The Extensions submenu of the … menu: what the toolbar icons do when they're hidden.
  toolbarMenuItems(): PageMenuItem[] {
    const listed = this.toolbar().map(
      (action): PageMenuItem => ({
        id: `${RUN_ITEM}${action.extensionId}`,
        label: action.name,
        enabled: action.enabled,
        shortcut: "",
        icon: { src: action.icon, name: action.name },
        badge: action.badge ? { text: action.badge.text.slice(0, 4), color: action.badge.background } : undefined,
      }),
    );
    const actions = this.menuActions.map(({ id, label }): PageMenuItem => ({ id, label, enabled: true, shortcut: "" }));
    return [...listed, ...(listed.length > 0 ? [separator("extensions-actions-separator")] : []), ...actions];
  }

  // Runs an item from pageMenuItems, actionMenuItems or toolbarMenuItems; false when the id isn't ours.
  runMenuItem(id: string, extensionId?: string, params: Electron.ContextMenuParams | null = null): boolean {
    if (id.startsWith(MENU_ITEM)) {
      this.service.menus.click(this.window, id.slice(MENU_ITEM.length), params);
      return true;
    }
    if (id.startsWith(RUN_ITEM)) {
      this.clickAction(id.slice(RUN_ITEM.length));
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
        this.setPinned(extensionId, true);
        break;
      case "unpin":
        this.setPinned(extensionId, false);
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

  pagePointer() {
    if (this.popup) this.closeActionPopup();
  }

  tabActivated() {
    this.closeActionPopup();
  }

  focusChanged(focused: boolean) {
    this.service.windowFocused(this.window, focused);
  }

  dispose() {
    for (const prompt of this.prompts.splice(0)) prompt.resolve(false);
    this.service.removeWindow(this.window);
  }
}
