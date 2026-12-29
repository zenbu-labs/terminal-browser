import type { Theme } from "../ui/theme";

type Rgba = [number, number, number, number];

export const BODY_FONT = `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
export const MONO_FONT = `ui-monospace, SFMono-Regular, Menlo, monospace`;

export const DOCUMENT_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src 'self' https: http: data:",
  "media-src 'self' https: http: data:",
  "font-src 'self' data:",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

function css(color: Rgba | undefined, fallback: string): string {
  if (!color) return fallback;
  const [r, g, b, a] = color;
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

export function pageColors(theme: Theme | null) {
  return {
    bg: css(theme?.bg, "#1e1e1e"),
    fg: css(theme?.fg, "#e6e6e6"),
    muted: css(theme?.muted, "#8a8f98"),
    accent: css(theme?.accent, "#6ea8ff"),
    hairline: css(theme?.hairline, "rgba(255,255,255,0.12)"),
    hover: css(theme?.hover, "rgba(255,255,255,0.12)"),
    surface: css(theme?.overlay, "#1e1e1e"),
    field: css(theme?.field, "rgba(255,255,255,0.06)"),
    red: css(theme?.red, "#f2777a"),
    green: css(theme?.green, "#99cc99"),
    yellow: css(theme?.yellow, "#ffcc66"),
    magenta: css(theme?.magenta, "#cc99cc"),
    cyan: css(theme?.cyan, "#66cccc"),
  };
}

export function syntaxStyles(theme: Theme | null): string {
  const { fg, muted, accent, red, green, yellow, magenta, cyan } = pageColors(theme);
  return `
  .syntax-comment { color: ${muted}; font-style: italic; }
  .syntax-keyword { color: ${magenta}; }
  .syntax-string, .syntax-inserted { color: ${green}; }
  .syntax-constant, .syntax-changed { color: ${yellow}; }
  .syntax-function, .syntax-heading { color: ${accent}; }
  .syntax-type, .syntax-property { color: ${cyan}; }
  .syntax-tag, .syntax-deleted { color: ${red}; }
  .syntax-text { color: ${fg}; }
  .syntax-heading, .syntax-strong { font-weight: 600; }
  .syntax-emphasis { font-style: italic; }`;
}
