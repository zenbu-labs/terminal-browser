import { createRef } from "react";
import type { RefObject } from "react";
import { initialWebViewState } from "@zenbu-labs/pixel";
import type { OpenWindowDecision, Page, PageHandle, WebViewHandle, WebViewState } from "@zenbu-labs/pixel";

import type { TabRow } from "../ui/types";
import { DOC_SCHEME, displayUrl, isLocalhost, isMarkdownDocument } from "../url";

export interface Tab {
  readonly id: number;
  readonly url: string;
  readonly ref: RefObject<WebViewHandle | null>;
  readonly transparent: boolean;
  page: Page | null;
  state: WebViewState;
  customTitle: string | null;
  targetId: string | null;
  agentControlAt: number | null;
  devtools: boolean;
  contentsId: number | null;
  openerId: number | null;
  lastAccessed: number;
}

// Hears about every tab once its page exists, for chrome.tabs events.
export interface TabObserver {
  ready(tab: Tab): void;
  updated(tab: Tab, previous: WebViewState): void;
  activated(tab: Tab): void;
  moved(tab: Tab, from: number, to: number): void;
  removed(tab: Tab): void;
}

export interface TabTarget {
  id: number;
  url: string;
  title: string;
  active: boolean;
  targetId: string | null;
  timeOrigin?: number | null;
  agentControlled: boolean;
}

export interface TabHost {
  createPage(tab: Tab): Page | null;
  onActivated(): void;
  onActiveState(state: WebViewState, urlChanged: boolean): void;
  onPageMenu(params: Electron.ContextMenuParams): void;
  onTabsChanged(): void;
  onTabOpened(opener: Tab, url: string): void;
  tabSwitchAllowed(): boolean;
  dialogOpen(id: number): boolean;
  requestRender(): void;
}

const parsedTtl = Number(process.env.TERMINAL_BROWSER_AGENT_CONTROL_MS);
const AGENT_CONTROL_TTL_MS = Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : 10_000;
const AGENT_CONTROL_SWEEP_MS = 500;

export function tabHandle(tab: Tab | null | undefined): PageHandle | null {
  return tab?.ref.current ?? tab?.page ?? null;
}

export class TabManager {
  private tabs: Tab[] = [];
  private activeId = 0;
  private seq = 1;
  private agentSweep: ReturnType<typeof setInterval> | null = null;
  private readonly waiting = new Map<Tab, (() => void)[]>();
  observer: TabObserver | null = null;

  constructor(
    private readonly host: TabHost,
    private readonly fallbackUrl: string,
  ) {}

  get active(): Tab | null {
    return this.tabs.find((tab) => tab.id === this.activeId) ?? null;
  }

  get activeHandle(): WebViewHandle | null {
    return this.active?.ref.current ?? null;
  }

  get activeState(): WebViewState | null {
    return this.active?.state ?? null;
  }

  get count(): number {
    return this.tabs.length;
  }

  all(): readonly Tab[] {
    return this.tabs;
  }

  create(url: string, activate = true, after?: Tab, openerId: number | null = null): Tab {
    const first = this.seq === 1;
    const tab: Tab = {
      id: this.seq++,
      url,
      ref: createRef<WebViewHandle>(),
      // we apply transparency on the tab only if the webview was created with the initial url being a ".md", and
      // intentionally don't detect if a new .md tab was loaded because it would force us to destroy the webview and
      // recreate it to apply transparency. The most clever implementation simply rebuilds browser state when this
      // happens, but it's a little complex and this case is much less often than initially spawning on .md for our users
      transparent: first && isMarkdownDocument(url),
      state: initialWebViewState(url),
      customTitle: null,
      targetId: null,
      agentControlAt: null,
      devtools: false,
      page: null,
      contentsId: null,
      openerId,
      lastAccessed: Date.now(),
    };
    tab.page = this.host.createPage(tab);
    const at = after ? this.tabs.indexOf(after) : -1;
    if (at >= 0) this.tabs.splice(at + 1, 0, tab);
    else this.tabs.push(tab);
    if (activate) this.activate(tab.id);
    this.host.onTabsChanged();
    this.host.requestRender();
    // The page exists once the render above has run, well before its first navigation commits.
    setImmediate(() => {
      if (this.tabs.includes(tab)) this.noticeContents(tab);
    });
    return tab;
  }

  private noticeContents(tab: Tab) {
    if (tab.contentsId !== null) return;
    let contents: Electron.WebContents | undefined;
    try {
      contents = tabHandle(tab)?.webContents;
    } catch {
      return;
    }
    if (!contents) return;
    tab.contentsId = contents.id;
    this.observer?.ready(tab);
    for (const resolve of this.waiting.get(tab) ?? []) resolve();
    this.waiting.delete(tab);
  }

  whenReady(tab: Tab): Promise<void> {
    this.noticeContents(tab);
    if (tab.contentsId !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const list = this.waiting.get(tab) ?? [];
      list.push(resolve);
      this.waiting.set(tab, list);
    });
  }

  byContentsId(contentsId: number): Tab | null {
    return this.tabs.find((tab) => tab.contentsId === contentsId) ?? null;
  }

  duplicate(id: number) {
    const tab = this.get(id);
    if (tab) this.create(tab.state.url, true, tab);
  }

  rename(id: number, title: string) {
    const tab = this.get(id);
    if (!tab) return;
    tab.customTitle = title.trim() || null;
    this.host.onTabsChanged();
    this.host.requestRender();
  }

  get(id: number): Tab | null {
    return this.tabs.find((tab) => tab.id === id) ?? null;
  }

  stateChanged(id: number, state: WebViewState) {
    const tab = this.get(id);
    if (!tab) return;
    const urlChanged = state.url !== tab.state.url;
    const previous = tab.state;
    tab.state = state;
    this.noticeContents(tab);
    if (tab.contentsId !== null) this.observer?.updated(tab, previous);
    if (!tab.targetId) void this.resolveTargetId(tab);
    if (tab.id === this.activeId) this.host.onActiveState(state, urlChanged);
    this.host.requestRender();
  }

  openWindow(id: number, details: Electron.HandlerDetails): OpenWindowDecision {
    const tab = this.get(id);
    if (!tab) return "deny";
    const wantsTab = details.disposition === "foreground-tab" || details.disposition === "background-tab";
    if (!wantsTab) {
      // a page-opened window (window.open with features) is a readable
      // same-origin child; never allow one onto a local file preview, or the
      // opener could read another local file's DOM through it
      if (details.url.startsWith(`${DOC_SCHEME}://`)) return "deny";
      return "popup";
    }
    this.create(details.url, details.disposition === "foreground-tab", undefined, tab.id);
    this.host.onTabOpened(tab, details.url);
    return "deny";
  }

  contextMenu(id: number, params: Electron.ContextMenuParams) {
    if (id === this.activeId) this.host.onPageMenu(params);
  }

  private async resolveTargetId(tab: Tab) {
    const handle = tabHandle(tab);
    if (!handle) return;
    try {
      const info = (await handle.cdp("Target.getTargetInfo")) as {
        targetInfo?: { targetId?: string };
      };
      tab.targetId = info.targetInfo?.targetId ?? null;
    } catch {
      tab.targetId = null;
    }
    if (tab.targetId) this.host.onTabsChanged();
  }

  private async fingerprint(tab: Tab): Promise<number | null> {
    const handle = tabHandle(tab);
    if (!handle) return null;
    try {
      const result = (await handle.cdp("Runtime.evaluate", {
        expression: "performance.timeOrigin",
        returnByValue: true,
      })) as { result?: { value?: number } };
      return typeof result.result?.value === "number" ? result.result.value : null;
    } catch {
      return null;
    }
  }

  activate(id: number) {
    const tab = this.get(id);
    if (!tab || (id !== this.activeId && !this.host.tabSwitchAllowed())) return;
    const changed = id !== this.activeId;
    this.activeId = id;
    tab.lastAccessed = Date.now();
    tabHandle(tab)?.focus();
    if (changed) this.observer?.activated(tab);
    this.host.onActivated();
    this.host.requestRender();
  }

  close(id: number) {
    const at = this.tabs.findIndex((t) => t.id === id);
    if (at < 0) return;
    const [closed] = this.tabs.splice(at, 1);
    this.waiting.delete(closed);
    this.observer?.removed(closed);
    closed.page?.close();
    if (this.activeId === id) {
      const fallback = this.tabs[Math.min(at, this.tabs.length - 1)];
      if (fallback) this.activate(fallback.id);
      else this.create(this.fallbackUrl);
    }
    this.host.onTabsChanged();
    this.host.requestRender();
  }

  move(id: number, index: number) {
    const from = this.tabs.findIndex((t) => t.id === id);
    if (from < 0) return;
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(Math.max(0, Math.min(index, this.tabs.length)), 0, tab);
    const to = this.tabs.indexOf(tab);
    if (from === to) return;
    this.observer?.moved(tab, from, to);
    this.host.onTabsChanged();
    this.host.requestRender();
  }

  has(id: number): boolean {
    return this.tabs.some((tab) => tab.id === id);
  }

  touchAgentControl(id: number): boolean {
    const tab = this.get(id);
    if (!tab) return false;
    const fresh = tab.agentControlAt == null;
    tab.agentControlAt = Date.now();
    this.startAgentSweep();
    if (fresh) {
      this.host.onTabsChanged();
      this.host.requestRender();
    }
    return true;
  }

  releaseAgentControl() {
    this.stopAgentSweep();
    let changed = false;
    for (const tab of this.tabs) {
      if (tab.agentControlAt == null) continue;
      tab.agentControlAt = null;
      changed = true;
    }
    if (!changed) return;
    this.host.onTabsChanged();
    this.host.requestRender();
  }

  private startAgentSweep() {
    if (this.agentSweep) return;
    this.agentSweep = setInterval(() => {
      const cutoff = Date.now() - AGENT_CONTROL_TTL_MS;
      let changed = false;
      let remaining = false;
      for (const tab of this.tabs) {
        if (tab.agentControlAt == null) continue;
        if (tab.agentControlAt < cutoff) {
          tab.agentControlAt = null;
          changed = true;
        } else {
          remaining = true;
        }
      }
      if (!remaining) this.stopAgentSweep();
      if (changed) {
        this.host.onTabsChanged();
        this.host.requestRender();
      }
    }, AGENT_CONTROL_SWEEP_MS);
  }

  private stopAgentSweep() {
    if (!this.agentSweep) return;
    clearInterval(this.agentSweep);
    this.agentSweep = null;
  }

  findByContents(contentsId: number): Tab | null {
    return (
      this.tabs.find((tab) => {
        try {
          return tabHandle(tab)?.webContents.id === contentsId;
        } catch {
          return false;
        }
      }) ?? null
    );
  }

  findByHandle(handle: WebViewHandle | null): Tab | null {
    if (!handle) return null;
    return this.tabs.find((tab) => tab.ref.current === handle) ?? null;
  }

  label(tab: Tab): string {
    return tab.customTitle ?? (tab.state.title || displayUrl(tab.state.url));
  }

  private showsUrl(tab: Tab, fullUrlWhenActive: boolean, url: string): boolean {
    if (!url) return false;
    if (fullUrlWhenActive && tab.id === this.activeId) return true;
    return tab.customTitle === null && isLocalhost(tab.state.url);
  }

  view(renamingId: number | null, fullUrlWhenActive: boolean, shownUrl: (tab: Tab) => string): TabRow[] {
    return this.tabs.map((tab) => ({
      id: tab.id,
      title:
        tab.id !== renamingId && this.showsUrl(tab, fullUrlWhenActive, shownUrl(tab))
          ? displayUrl(shownUrl(tab))
          : this.label(tab),
      renaming: tab.id === renamingId,
      favicon: tab.state.favicon,
      active: tab.id === this.activeId,
      agentControlled: tab.agentControlAt != null,
      audible: tab.state.audible,
      muted: tab.state.muted,
      capturing: tab.state.capturing,
    }));
  }

  registryView(): TabTarget[] {
    return this.tabs.map((tab) => ({
      id: tab.id,
      url: tab.state.url,
      title: tab.state.title,
      active: tab.id === this.activeId,
      targetId: tab.targetId,
      agentControlled: tab.agentControlAt != null,
    }));
  }

  async targets(): Promise<TabTarget[]> {
    return Promise.all(
      this.tabs.map(async (tab) => {
        if (!tab.targetId) await this.resolveTargetId(tab);
        return {
          id: tab.id,
          url: tab.state.url,
          title: tab.state.title,
          active: tab.id === this.activeId,
          targetId: tab.targetId,
          timeOrigin: this.host.dialogOpen(tab.id) ? null : await this.fingerprint(tab),
          agentControlled: tab.agentControlAt != null,
        };
      }),
    );
  }

  stopAll() {
    this.stopAgentSweep();
    this.waiting.clear();
    for (const tab of this.tabs) tab.page?.close();
    this.tabs = [];
    this.activeId = 0;
  }
}
