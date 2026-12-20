// What chrome.tabs reports about a tab that the pane itself doesn't track.
export interface TabExtras {
  reportedUrl: string;
  committed: boolean;
  pendingUrl: string | null;
  faviconCandidates: string[];
  favIconUrl: string | undefined;
  discarded: boolean;
  navigatingFromExtension: boolean;
}

export class TabStates {
  private readonly entries = new Map<number, TabExtras>();

  get(contentsId: number): TabExtras {
    let entry = this.entries.get(contentsId);
    if (!entry) {
      entry = {
        reportedUrl: "",
        committed: false,
        pendingUrl: null,
        faviconCandidates: [],
        favIconUrl: undefined,
        discarded: false,
        navigatingFromExtension: false,
      };
      this.entries.set(contentsId, entry);
    }
    return entry;
  }

  peek(contentsId: number): TabExtras | null {
    return this.entries.get(contentsId) ?? null;
  }

  delete(contentsId: number) {
    this.entries.delete(contentsId);
  }
}
