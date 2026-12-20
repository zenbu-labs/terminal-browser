// Extension names, paths and errors are written by strangers. Their control
// characters are printed as visible escapes (\e, \x07, \u202e) so they can't
// move the cursor, set the clipboard, retitle the window or reorder text.
const CONTROL = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const CONTROL_EXCEPT_NEWLINE_AND_TAB = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const NAMED: Record<string, string> = { "\n": "\\n", "\t": "\\t", "\r": "\\r", "\x1b": "\\e" };

function unicodeEscape(char: string): string {
  return `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
}

function visible(char: string): string {
  const code = char.charCodeAt(0);
  return NAMED[char] ?? (code < 0x80 ? `\\x${code.toString(16).padStart(2, "0")}` : unicodeEscape(char));
}

export function oneLine(text: string): string {
  return text.replace(CONTROL, visible);
}

export function printable(text: string): string {
  return text.replace(CONTROL_EXCEPT_NEWLINE_AND_TAB, visible);
}

export function out(text: string) {
  process.stdout.write(printable(text));
}

export function err(text: string) {
  process.stderr.write(printable(text));
}

export function outJson(value: unknown) {
  process.stdout.write(`${(JSON.stringify(value, null, 2) ?? "null").replace(CONTROL_EXCEPT_NEWLINE_AND_TAB, unicodeEscape)}\n`);
}
