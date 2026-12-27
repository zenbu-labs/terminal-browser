import { linuxDisplayHz } from "./linux-display";
import { installedBinding } from "./react/binding";
import { browserHost } from "./web/provider";

import type { EngineInfo } from "./react";
import type { Terminal } from "./terminal";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Displays {
  scaleFactors(): number[];
  cursorScale(): number;
  scaleAt(bounds: Rect): number;
}

export function displayHz(): number {
  const hz = browserHost?.screen.getPrimaryDisplay().displayFrequency ?? activeDisplays()[0]?.hz;
  if (hz && hz > 0) return Math.round(hz);
  return process.platform === "linux" ? Math.round(linuxDisplayHz()) : 60;
}

function activeDisplays() {
  return installedBinding()?.activeDisplays?.() ?? [];
}

function matchingScale(bounds?: Rect): number {
  let best = -1;
  let scale = 1;
  for (const display of activeDisplays()) {
    const { x, y, width, height } = bounds ?? display;
    const w = Math.min(x + width, display.x + display.width) - Math.max(x, display.x);
    const h = Math.min(y + height, display.y + display.height) - Math.max(y, display.y);
    const area = Math.max(0, w) * Math.max(0, h);
    if (area > best) {
      best = area;
      scale = display.scale;
    }
    if (!bounds) break;
  }
  return scale;
}

export const electronDisplays: Displays = {
  scaleFactors: () => browserHost?.screen.getAllDisplays().map(display => display.scaleFactor) ?? activeDisplays().map(display => display.scale),
  cursorScale() {
    if (browserHost) return browserHost.screen.getDisplayNearestPoint(browserHost.screen.getCursorScreenPoint()).scaleFactor;
    const point = installedBinding()?.cursorPosition?.();
    return matchingScale(point ? { x: point[0], y: point[1], width: 1, height: 1 } : undefined);
  },
  scaleAt: bounds => browserHost?.screen.getDisplayMatching(bounds).scaleFactor ?? matchingScale(bounds),
};

export function hostDisplayScale(
  terminal: Terminal | null,
  env: NodeJS.ProcessEnv,
  displays: Displays = electronDisplays,
): number {
  const explicit = Number(env.PIXEL_DISPLAY_SCALE);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  if (terminal?.reportsCssPixels) return 1;
  return displays.cursorScale();
}

const REMOTE = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"];

export function knownDisplayScale(
  terminal: Terminal | null,
  env: NodeJS.ProcessEnv,
  displays: Displays = electronDisplays,
): number | null {
  if (Number(env.PIXEL_DISPLAY_SCALE) > 0 || terminal?.reportsCssPixels) return hostDisplayScale(terminal, env, displays);
  if (REMOTE.some((name) => env[name]) || displays.scaleFactors().length === 0) return null;
  return hostDisplayScale(terminal, env, displays);
}

type PaneSize = Pick<EngineInfo, "width" | "height" | "basePx" | "cellWidth" | "cellHeight">;

export class PageScaler {
  private last: { basePx: number; width: number; height: number } | null = null;
  private scale: number;

  constructor(
    private readonly displays: Displays,
    private readonly createdAt: number,
    shownAt = createdAt,
  ) {
    this.scale = shownAt;
  }

  get displayScale(): number {
    return this.scale;
  }

  get pageZoom(): number {
    return this.scale / this.createdAt;
  }

  located(window: Rect): number | null {
    return this.settle(this.displays.scaleAt(window));
  }

  resized(info: PaneSize): number | null {
    const { width, height, basePx, cellWidth, cellHeight } = info;
    const prev = this.last;
    this.last = { basePx, width, height };
    if (!prev || !prev.basePx || !basePx) return null;
    const ratio = basePx / prev.basePx;
    if (!Number.isFinite(ratio) || ratio <= 0 || Math.abs(ratio - 1) < 0.01) return null;
    if (resized(width, prev.width, cellWidth) || resized(height, prev.height, cellHeight)) {
      return this.movedDisplay(width / prev.width, height / prev.height, ratio);
    }
    return ratio;
  }

  // The terminal window keeps its size in points when it moves to another display, so its
  // pixel size and font size all change by the ratio between the two displays' scales
  private movedDisplay(widthRatio: number, heightRatio: number, fontRatio: number): number | null {
    if (!near(heightRatio, widthRatio, 0.05) || !near(fontRatio, widthRatio, 0.1)) return null;
    const target = this.scale * widthRatio;
    const landed = this.displays.scaleFactors().find((scale) => near(scale, target, 0.05));
    return landed === undefined ? null : this.settle(landed);
  }

  private settle(scale: number): number | null {
    if (near(scale, this.scale, 0.001)) return null;
    const ratio = scale / this.scale;
    this.scale = scale;
    return ratio;
  }
}

function near(value: number, target: number, tolerance: number): boolean {
  return Math.abs(value - target) <= target * tolerance;
}

// hacky solution for tabs opened in background in rex, if a pane resizes and zooms at the same time we do not consider that as a zoom event and only a resize event, this can definitely lead to bugs if something legitmate tries to zoom this way
function resized(size: number, before: number, cell: number): boolean {
  return Math.abs(size - before) > Math.max(before * 0.1, cell * 2);
}
