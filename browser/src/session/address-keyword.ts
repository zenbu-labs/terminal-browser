import type { EngineKeyEvent, Extensions, OmniboxDisposition, OmniboxInput, OmniboxKeyword } from "@zenbu-labs/pixel";

import { listStep } from "shared";

import type { KeywordView } from "../ui/types";

export class AddressKeyword {
  private input: OmniboxInput | null = null;
  private typed = "";
  private index = 0;
  private candidate: OmniboxKeyword | null = null;

  constructor(
    private readonly extensions: () => Extensions | null,
    private readonly changed: () => void,
  ) {}

  get active(): boolean {
    return this.input !== null;
  }

  private keywordFor(word: string): OmniboxKeyword | null {
    return this.extensions()?.keywords().find(({ keyword }) => keyword.toLowerCase() === word.toLowerCase()) ?? null;
  }

  type(text: string): string {
    if (this.input) {
      this.typed = text;
      this.index = 0;
      this.input.change(text);
      return text;
    }
    const word = /^(\S+)\s([^]*)$/.exec(text);
    const keyword = word ? this.keywordFor(word[1]) : null;
    if (word && keyword) return this.start(keyword, word[2]);
    this.candidate = this.keywordFor(text);
    return text;
  }

  get text(): string {
    return this.typed;
  }

  private start(keyword: OmniboxKeyword, rest: string): string {
    this.candidate = null;
    this.input = this.extensions()?.startKeyword(keyword, this.changed) ?? null;
    this.typed = "";
    this.index = 0;
    return this.type(rest);
  }

  view(): KeywordView | null {
    if (!this.input) return null;
    const { name, icon } = this.input.keyword;
    const rows = this.input.rows().map((row) => ({ runs: row.description, deletable: row.deletable }));
    return { name, icon, rows, index: Math.min(this.index, Math.max(0, rows.length - 1)) };
  }

  captureKeys(): string[] {
    if (this.input) return this.typed ? ["enter", "up", "down"] : ["enter", "up", "down", "backspace"];
    return this.candidate ? ["tab"] : [];
  }

  key(event: EngineKeyEvent, disposition: OmniboxDisposition): { text: string; done: boolean } | null {
    if (!this.input) {
      if (event.key !== "tab" || !this.candidate) return null;
      return { text: this.start(this.candidate, ""), done: false };
    }
    const step = listStep(event);
    const count = this.input.rows().length;
    if (step && count > 0) {
      this.index = (this.index + step + count) % count;
      this.changed();
      return { text: this.typed, done: false };
    }
    if (event.key === "enter") {
      this.enter(this.index, disposition);
      return { text: "", done: true };
    }
    if (event.key === "backspace" && !this.typed) {
      const word = this.input.keyword.keyword;
      this.cancel();
      this.candidate = this.keywordFor(word);
      return { text: word, done: false };
    }
    return null;
  }

  enter(index: number, disposition: OmniboxDisposition) {
    this.input?.enter(index, disposition);
    this.input = null;
  }

  remove(index: number) {
    this.input?.delete(index);
  }

  cancel() {
    this.input?.cancel();
    this.input = null;
    this.typed = "";
    this.candidate = null;
  }
}
