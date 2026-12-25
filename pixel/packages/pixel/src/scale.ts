import { screen } from "electron";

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

export const electronDisplays: Displays = {
  scaleFactors: () => screen.getAllDisplays().map((display) => display.scaleFactor),
  cursorScale: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).scaleFactor,
  scaleAt: (bounds) => screen.getDisplayMatching(bounds).scaleFactor,
};

// Pages are created before a later lookup could finish, and a zoom set on a page that is still
// loading is lost, so the terminal window is found before the first page exists
export function hostDisplayScale(
  terminal: Terminal | null,
  env: NodeJS.ProcessEnv,
  displays: Displays = electronDisplays,
  terminalWindow: () => Rect | null = () => null,
): number {
  const explicit = Number(env.PIXEL_DISPLAY_SCALE);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  if (terminal?.reportsCssPixels) return 1;
  if (new Set(displays.scaleFactors()).size > 1) {
    const window = terminalWindow();
    if (window) return displays.scaleAt(window);
  }
  return displays.cursorScale();
}

type PaneSize = Pick<EngineInfo, "width" | "height" | "basePx" | "cellWidth" | "cellHeight">;

export class PageScaler {
  private last: { basePx: number; width: number; height: number } | null = null;
  private scale: number;

  constructor(
    private readonly displays: Displays,
    private readonly createdAt: number,
  ) {
    this.scale = createdAt;
  }

  get pageZoom(): number {
    return this.scale / this.createdAt;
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
