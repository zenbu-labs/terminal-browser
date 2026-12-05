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

type PaneSize = Pick<EngineInfo, "width" | "height" | "basePx" | "cellWidth" | "cellHeight">;

export class PageScaler {
  private last: { basePx: number; width: number; height: number } | null = null;

  constructor(
    private readonly displays: Displays,
    private readonly createdAt: number,
  ) {}

  get pageZoom(): number {
    return 1;
  }

  located(_window: Rect): number | null {
    return null;
  }

  resized(info: PaneSize): number | null {
    const { width, height, basePx, cellWidth, cellHeight } = info;
    const prev = this.last;
    this.last = { basePx, width, height };
    if (!prev || !prev.basePx || !basePx) return null;
    const ratio = basePx / prev.basePx;
    if (!Number.isFinite(ratio) || ratio <= 0 || Math.abs(ratio - 1) < 0.01) return null;
    // hacky solution for tabs opened in background in rex, if a pane resizes and zooms at the same time we do not consider that as a zoom event and only a resize event, this can definitely lead to bugs if something legitmate tries to zoom this way
    if (resized(width, prev.width, cellWidth) || resized(height, prev.height, cellHeight)) return null;
    return ratio;
  }
}

function resized(size: number, before: number, cell: number): boolean {
  return Math.abs(size - before) > Math.max(before * 0.1, cell * 2);
}
