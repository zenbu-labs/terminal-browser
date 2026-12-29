import type { WebContents } from "electron";

import type { PageHost } from "../../web/host";
import type { WebViewState } from "../../web/types";
import type { ViewPlace } from "../link";
import type { TabId, WindowId } from "../types";

export interface Tab {
  readonly id: TabId;
  readonly host: PageHost;
  readonly contents: WebContents;
  readonly contentsId: number;
  readonly url: string;
  openerId: TabId | null;
  state: WebViewState;
  place: ViewPlace;
  lastAccessed: number;
  announced: boolean;
}

export type WindowType = "normal" | "popup";

export class ExtensionWindow {
  private readonly list: Tab[] = [];
  activeTab: Tab | null = null;
  order: Tab[] = [];
  announced = false;

  constructor(
    readonly id: number,
    readonly key: WindowId,
    public type: WindowType,
  ) {}

  add(tab: Tab) {
    this.list.push(tab);
  }

  delete(tab: Tab) {
    const at = this.list.indexOf(tab);
    if (at >= 0) this.list.splice(at, 1);
    if (this.activeTab === tab) this.activeTab = null;
  }

  all(): Tab[] {
    return [...this.list].sort((a, b) => a.place.index - b.place.index);
  }

  get(id: TabId): Tab | null {
    return this.list.find((tab) => tab.id === id) ?? null;
  }

  byContentsId(contentsId: number): Tab | null {
    return this.list.find((tab) => tab.contentsId === contentsId) ?? null;
  }

  get active(): Tab | null {
    return this.list.find((tab) => tab.place.active) ?? this.activeTab ?? this.all()[0] ?? null;
  }

  get focused(): boolean {
    return this.list.some((tab) => tab.place.focused);
  }

  get size(): { width: number; height: number } {
    return this.active?.host.cssSize() ?? { width: 0, height: 0 };
  }
}

export type TabRef = { window: ExtensionWindow; tab: Tab };

export function movedTab(before: Tab[], after: Tab[]): { tab: Tab; from: number; to: number } | null {
  const at = before.findIndex((tab, index) => after[index] !== tab);
  if (at < 0) return null;
  const without = (tabs: Tab[], tab: Tab) => tabs.filter((other) => other !== tab);
  const same = (tab: Tab) => without(before, tab).every((other, index) => without(after, tab)[index] === other);
  const tab = [before[at], after[at]].find(same) ?? before[at];
  return { tab, from: before.indexOf(tab), to: after.indexOf(tab) };
}
