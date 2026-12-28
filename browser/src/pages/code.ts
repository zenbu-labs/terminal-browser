import type { Theme } from "../ui/theme";
import { highlight } from "./highlight";
import { MONO_FONT, escape, pageColors, syntaxStyles } from "./style";

export async function renderCode(source: string, title: string, language: string, theme: Theme | null): Promise<string> {
  const code = source.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const lines = ((await highlight(code, language)) ?? escape(code)).split("\n");
  const { fg, muted, accent, field } = pageColors(theme);
  const body = lines.map((line, index) => `<span class="line" id="L${index + 1}">${line}</span>`).join("\n");
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escape(title)}</title>
<style>
  :root { color-scheme: dark light; }
  html, body { margin: 0; background: transparent; color: ${fg}; }
  pre { margin: 0; padding: 16px 0 48px; width: max-content; min-width: 100%; font: 13px/1.55 ${MONO_FONT}; tab-size: 4; counter-reset: line; }
  code { font: inherit; }
  .line { display: inline-block; min-width: 100%; box-sizing: border-box; padding-right: 24px; counter-increment: line; scroll-margin-top: 30vh; }
  .line::before {
    content: counter(line); display: inline-block; width: ${String(lines.length).length}ch; padding: 0 2ch 0 16px;
    text-align: right; color: ${muted}; opacity: 0.7; user-select: none;
  }
  .line:target { background: ${field}; box-shadow: inset 2px 0 ${accent}; }
  .line:target::before { color: ${accent}; opacity: 1; }
  ${syntaxStyles(theme)}
</style></head>
<body><pre><code>${body}</code></pre></body></html>`;
}
