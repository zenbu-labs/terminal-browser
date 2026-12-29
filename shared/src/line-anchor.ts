export function splitLineAnchor(input: string): { file: string; anchor: string } {
  const match = /^(.+)(#L\d+)$/.exec(input);
  return match ? { file: match[1], anchor: match[2] } : { file: input, anchor: "" };
}
