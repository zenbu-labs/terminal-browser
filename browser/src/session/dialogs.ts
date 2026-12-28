import type { DialogAnswer, DialogRequest } from "@zenbu-labs/pixel";

import type { DialogSource, DialogView } from "../ui/types";

interface PendingDialog {
  id: number;
  tabId: number;
  request: DialogRequest;
  text: string;
  resolve(answer: DialogAnswer): void;
}

export interface DialogHost {
  requestRender(): void;
  opened(tabId: number): void;
  answered(tabId: number): void;
}

export class TabDialogs {
  private pending: PendingDialog[] = [];
  private seq = 0;

  constructor(private readonly host: DialogHost) {}

  request(tabId: number, request: DialogRequest): Promise<DialogAnswer> {
    return new Promise((resolve) => {
      const dialog: PendingDialog = { id: ++this.seq, tabId, request, text: request.defaultText, resolve };
      this.pending.push(dialog);
      request.signal.addEventListener("abort", () => this.drop((candidate) => candidate === dialog));
      this.host.requestRender();
      if (this.current(tabId) === dialog) this.host.opened(tabId);
    });
  }

  has(tabId: number): boolean {
    return this.current(tabId) !== null;
  }

  view(tabId: number): DialogView | null {
    const dialog = this.current(tabId);
    if (!dialog) return null;
    const { type, message, reload } = dialog.request;
    return { id: dialog.id, type, source: sourceOf(dialog.request), message, text: dialog.text, reload };
  }

  type(tabId: number, text: string) {
    const dialog = this.current(tabId);
    if (dialog) dialog.text = text;
  }

  answer(tabId: number, accepted: boolean, text?: string) {
    const dialog = this.current(tabId);
    if (!dialog) return;
    if (text !== undefined) dialog.text = text;
    this.drop((candidate) => candidate === dialog, { accepted, text: dialog.text });
  }

  dismissWhatOnlyAPersonCanAnswer() {
    this.drop(({ request }) => request.type === "prompt" || request.type === "beforeunload");
  }

  closed(tabId: number) {
    this.drop((dialog) => dialog.tabId === tabId);
  }

  private current(tabId: number): PendingDialog | null {
    return this.pending.find((dialog) => dialog.tabId === tabId) ?? null;
  }

  private drop(matches: (dialog: PendingDialog) => boolean, answer: DialogAnswer = { accepted: false }) {
    const dropped = this.pending.filter(matches);
    if (dropped.length === 0) return;
    this.pending = this.pending.filter((dialog) => !matches(dialog));
    for (const dialog of dropped) dialog.resolve(answer);
    for (const tabId of new Set(dropped.map((dialog) => dialog.tabId))) {
      if (this.has(tabId)) this.host.opened(tabId);
      else this.host.answered(tabId);
    }
    this.host.requestRender();
  }
}

function sourceOf(request: DialogRequest): DialogSource {
  const host = displayOrigin(request.origin);
  if (!host) return { kind: "page" };
  if (request.embedder && request.origin !== request.embedder) return { kind: "embedded", host };
  return { kind: "site", host };
}

function displayOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol === "http:" || url.protocol === "https:") return url.host;
    return url.host ? origin : null;
  } catch {
    return null;
  }
}
