import type { EngineCalls, OmniboxRow } from "./link";
import { parseDescription, plainDescription } from "./omnibox-xml";

export type OmniboxDisposition = "currentTab" | "newForegroundTab" | "newBackgroundTab";

export interface OmniboxKeyword {
  extensionId: string;
  keyword: string;
  name: string;
  icon: string | null;
}

export interface OmniboxInput {
  readonly keyword: OmniboxKeyword;
  rows(): OmniboxRow[];
  change(text: string): void;
  enter(index: number, disposition: OmniboxDisposition): void;
  delete(index: number): void;
  cancel(): void;
}

const MAX_SUGGESTIONS = 6;

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

class Input implements OmniboxInput {
  private requestId = 0;
  private text = "";
  private suggestions: OmniboxRow[] = [];
  private finished = false;

  constructor(
    private readonly omnibox: Omnibox,
    readonly keyword: OmniboxKeyword,
    private readonly onChange: () => void,
  ) {
    omnibox.dispatch(this, "omnibox.onInputStarted", []);
  }

  change(text: string) {
    if (this.finished || text === this.text) return;
    this.text = text;
    this.requestId = this.omnibox.nextRequestId();
    this.suggestions = [];
    this.omnibox.dispatch(this, "omnibox.onInputChanged", [text, this.requestId]);
    this.onChange();
  }

  suggested(requestId: number, rows: OmniboxRow[]) {
    if (this.finished || requestId !== this.requestId) return;
    this.suggestions = rows.slice(0, MAX_SUGGESTIONS);
    this.onChange();
  }

  rows(): OmniboxRow[] {
    const typed = this.omnibox.defaultRow(this.keyword.extensionId, this.text);
    return typed ? [typed, ...this.suggestions] : this.suggestions;
  }

  enter(index: number, disposition: OmniboxDisposition) {
    const row = this.rows()[index];
    this.finish("omnibox.onInputEntered", [row ? row.content : this.text, disposition]);
  }

  delete(index: number) {
    const row = this.rows()[index];
    if (this.finished || !row?.deletable) return;
    this.suggestions = this.suggestions.filter((suggestion) => suggestion !== row);
    this.omnibox.dispatch(this, "omnibox.onDeleteSuggestion", [plainDescription(row.description)]);
    this.onChange();
  }

  cancel() {
    this.finish("omnibox.onInputCancelled", []);
  }

  private finish(event: string, args: unknown[]) {
    if (this.finished) return;
    this.finished = true;
    this.omnibox.finished(this);
    this.omnibox.dispatch(this, event, args);
  }

  refresh() {
    if (!this.finished) this.onChange();
  }
}

export class Omnibox {
  private readonly defaults = new Map<string, string>();
  private readonly inputs = new Set<Input>();
  private requestSeq = 0;

  constructor(private readonly engine: () => EngineCalls | null) {}

  start(keyword: OmniboxKeyword, onChange: () => void): OmniboxInput {
    const input = new Input(this, keyword, onChange);
    this.inputs.add(input);
    return input;
  }

  finished(input: Input) {
    this.inputs.delete(input);
  }

  nextRequestId(): number {
    return ++this.requestSeq;
  }

  dispatch(input: Input, event: string, args: unknown[]) {
    void this.engine()?.omnibox(input.keyword.extensionId, event, args);
  }

  unloaded(id: string) {
    this.defaults.delete(id);
    for (const input of this.inputs) if (input.keyword.extensionId === id) this.inputs.delete(input);
  }

  defaultRow(id: string, text: string): OmniboxRow | null {
    const template = this.defaults.get(id);
    if (template === undefined) return text ? { content: text, description: [{ text, styles: [] }], deletable: false } : null;
    try {
      return { content: text, description: parseDescription(template.replaceAll("%s", escapeXml(text))), deletable: false };
    } catch {
      return { content: text, description: [{ text, styles: [] }], deletable: false };
    }
  }

  setDefault(id: string, description: string) {
    this.defaults.set(id, description);
    for (const input of this.inputs) if (input.keyword.extensionId === id) input.refresh();
  }

  rows(id: string, requestId: number, rows: OmniboxRow[]) {
    for (const input of this.inputs) if (input.keyword.extensionId === id) input.suggested(requestId, rows);
  }
}
