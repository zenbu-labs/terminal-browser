import { screen } from "electron";

import type { EngineInfo } from "./react";
import type { Terminal } from "./terminal";
import { debug } from "./debug";
import { terminalWindowScale } from "./terminal/window";

export function hostDisplayScale(
  terminal: Terminal | null,
  env: NodeJS.ProcessEnv,
  tty: string | undefined,
): number {
  const [source, scale] = chooseDisplayScale(terminal, env, tty);
  debug("display scale", { source, scale });
  return scale;
}

function chooseDisplayScale(
  terminal: Terminal | null,
  env: NodeJS.ProcessEnv,
  tty: string | undefined,
): [string, number] {
  const explicit = Number(env.PIXEL_DISPLAY_SCALE);
  if (Number.isFinite(explicit) && explicit > 0) return ["PIXEL_DISPLAY_SCALE", explicit];
  if (terminal?.reportsCssPixels) return ["css pixels", 1];
  const scales = new Set(screen.getAllDisplays().map((display) => display.scaleFactor));
  if (scales.size === 1) return ["only display scale", [...scales][0]];
  const windowScale = tty ? terminalWindowScale(tty) : null;
  if (windowScale !== null) return ["terminal window", windowScale];
  return ["display under pointer", screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).scaleFactor];
}

export class CellZoomFollower {
  private last: { basePx: number; width: number; height: number } | null = null;

  ratio(info: EngineInfo): number | null {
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
