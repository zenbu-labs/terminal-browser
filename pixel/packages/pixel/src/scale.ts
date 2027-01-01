import { linuxDisplayHz } from "./linux-display";
import { installedBinding } from "./react/binding";
import { browserHost } from "./web/provider";

import type { EngineInfo } from "./react";

export function displayHz(): number {
  const hz = browserHost?.screen.getPrimaryDisplay().displayFrequency ?? (process.platform === "linux" ? linuxDisplayHz() : installedBinding()?.activeDisplays?.()[0]?.hz);
  return hz && hz > 0 ? Math.round(hz) : 60;
}

type PaneSize = Pick<EngineInfo, "width" | "height" | "cellWidth" | "cellHeight" | "displayScale">;

export class PageScaler {
  private last: { cellHeight: number; width: number; height: number } | null = null;
  private scale: number;

  constructor(
    private readonly createdAt: number,
    shownAt = createdAt,
  ) {
    this.scale = shownAt;
  }

  get pageZoom(): number {
    return this.scale / this.createdAt;
  }

  resized(info: PaneSize): number | null {
    const { width, height, cellWidth, cellHeight, displayScale } = info;
    const prev = this.last;
    this.last = { cellHeight, width, height };
    if (Math.abs(displayScale - this.scale) > this.scale * 0.001) {
      const ratio = displayScale / this.scale;
      this.scale = displayScale;
      return ratio;
    }
    if (!prev || !prev.cellHeight || !cellHeight) return null;
    const ratio = cellHeight / prev.cellHeight;
    if (!Number.isFinite(ratio) || ratio <= 0 || Math.abs(ratio - 1) < 0.01) return null;
    if (resized(width, prev.width, cellWidth) || resized(height, prev.height, cellHeight)) return null;
    return ratio;
  }
}

// hacky solution for tabs opened in background in rex, if a pane resizes and zooms at the same time we do not consider that as a zoom event and only a resize event, this can definitely lead to bugs if something legitmate tries to zoom this way
function resized(size: number, before: number, cell: number): boolean {
  return Math.abs(size - before) > Math.max(before * 0.1, cell * 2);
}
