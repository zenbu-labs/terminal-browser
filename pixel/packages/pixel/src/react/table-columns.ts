const MIN_COLUMN = 3;
const LONG_WORD = 24;
const MARK_COLUMNS = 3;

const WIDE = /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const ZERO = /(?!\ufe0f)[\p{Mn}\p{Me}\u200b-\u200d]/u;

export interface ColumnNeed {
  natural: number;
  word: number;
}

function columnsOf(text: string): number {
  let columns = 0;
  for (const char of text) columns += char === "\uFFFC" ? MARK_COLUMNS : ZERO.test(char) ? 0 : WIDE.test(char) ? 2 : 1;
  return columns;
}

export function columnNeed(texts: readonly string[]): ColumnNeed {
  const widest = (separator: RegExp) => texts.reduce((most, text) => text.split(separator).reduce((max, part) => Math.max(max, columnsOf(part)), most), MIN_COLUMN);
  return { natural: widest(/\n/), word: Math.min(LONG_WORD, widest(/[ \n]+/)) };
}

export interface TableSpacing {
  columns: number;
  separator: number;
  frame: number;
  padding: number;
  unit: number;
}

export function tableChrome({ columns, separator, frame, padding, unit }: TableSpacing): number {
  const snap = (value: number) => (unit > 1 ? Math.round(value / unit) * unit : value);
  const rail = unit > 1 && separator > 0 ? Math.max(0, unit - separator) : 0;
  return (columns + 1) * rail + 2 * snap(frame) + 2 * columns * snap(padding);
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

function fill(room: number, high: number, at: (level: number) => number[]): number[] {
  let low = 0;
  for (let step = 0; step < 40; step++) {
    const middle = (low + high) / 2;
    if (sum(at(middle)) <= room) low = middle;
    else high = middle;
  }
  return at(low);
}

export function planColumns(needs: readonly ColumnNeed[], room: number): number[] {
  const natural = needs.map((need) => need.natural);
  if (sum(natural) <= room) return natural;
  const words = needs.map((need) => need.word);
  if (sum(words) > room) return fill(room, Math.max(...words), (level) => words.map((word) => Math.min(word, level)));
  return fill(room, Math.sqrt(Math.max(...natural)), (level) => needs.map((need) => Math.min(need.natural, Math.max(need.word, level * Math.sqrt(need.natural)))));
}
