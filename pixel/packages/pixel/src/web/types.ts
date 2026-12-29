import type { TextureInfo } from "electron";

export type DevtoolsDock = "bottom" | "right";

export type ColorScheme = "dark" | "light";

export function colorSchemeFor(background: string): ColorScheme {
  const n = parseInt(background.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128 ? "dark" : "light";
}

export interface WebViewState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  findMatches: { active: number; total: number } | null;
  zoom: number;
  favicon: string | null;
  audible: boolean;
  muted: boolean;
  capturing: MediaCapture;
}

export interface MediaCapture {
  video: boolean;
  audio: boolean;
  display: boolean;
}

export function initialWebViewState(url: string): WebViewState {
  return {
    url,
    title: "",
    loading: true,
    canGoBack: false,
    canGoForward: false,
    findMatches: null,
    zoom: 1,
    favicon: null,
    audible: false,
    muted: false,
    capturing: { video: false, audio: false, display: false },
  };
}

export interface SurfaceLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

export interface ScreenSize {
  width: number;
  height: number;
}

export function cssSize(width: number, height: number, scale: number) {
  return {
    width: Math.max(1, Math.floor(width / scale)),
    height: Math.max(1, Math.floor(height / scale)),
  };
}

// The smallest size in device pixels that cssSize turns back into this many CSS pixels
export function deviceSize(cssWidth: number, cssHeight: number, scale: number) {
  const side = (css: number) => {
    const device = Math.ceil(css * scale);
    return Math.floor(device / scale) < css ? device + 1 : device;
  };
  return { width: side(cssWidth), height: side(cssHeight) };
}

export function snapToCssGrid(width: number, height: number, scale: number) {
  const css = cssSize(width, height, scale);
  return { width: Math.round(css.width * scale), height: Math.round(css.height * scale) };
}

export function renderScaleFor(layout: SurfaceLayout) {
  const explicit = Number(process.env.PIXEL_RENDER_SCALE);
  if (Number.isFinite(explicit) && explicit > 0) {
    return Math.max(0.5, Math.min(layout.scale, explicit));
  }
  const maxPixels = Number(process.env.PIXEL_MAX_PIXELS ?? 0);
  if (!Number.isFinite(maxPixels) || maxPixels <= 0) return layout.scale;
  const cssPixels = layout.width * layout.height / (layout.scale * layout.scale);
  return Math.max(0.5, Math.min(layout.scale, Math.sqrt(maxPixels / cssPixels)));
}

export function frameSizeFor(layout: SurfaceLayout, renderScale: number) {
  const css = cssSize(layout.width, layout.height, layout.scale);
  return { width: css.width * renderScale, height: css.height * renderScale };
}

export function frameFits(frame: { width: number; height: number } | null, layout: SurfaceLayout, renderScale: number) {
  if (!frame) return false;
  const size = frameSizeFor(layout, renderScale);
  return Math.abs(frame.width - size.width) <= 1 && Math.abs(frame.height - size.height) <= 1;
}

export function damageOf(info: TextureInfo) {
  const rect = info.metadata?.captureUpdateRect;
  if (!rect || rect.width <= 0 || rect.height <= 0) return undefined;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

export function paintedNothing(info: TextureInfo) {
  const rect = info.metadata?.captureUpdateRect;
  return !!rect && (rect.width <= 0 || rect.height <= 0);
}
