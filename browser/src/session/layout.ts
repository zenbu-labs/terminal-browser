import type { DevtoolsDock, EngineInfo } from "@zenbu-labs/pixel";

export interface SurfaceLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

function snapToCssGrid(width: number, height: number, scale: number) {
  const css = {
    width: Math.max(1, Math.floor(width / scale)),
    height: Math.max(1, Math.floor(height / scale)),
  };
  return { width: Math.round(css.width * scale), height: Math.round(css.height * scale) };
}
import type { ChromeLayout } from "../ui/types";

export interface SessionLayout {
  chrome: ChromeLayout;
  surface: SurfaceLayout;
  devtools: SurfaceLayout | null;
}

export interface DevtoolsPlacement {
  dock: DevtoolsDock;
  fraction: number;
}

export function clampDevtoolsFraction(value: number): number {
  return Math.max(0.15, Math.min(0.85, value));
}

export function dividerFraction(
  page: { x: number; y: number; width: number; height: number },
  devtools: { x: number; y: number; width: number; height: number; dock: DevtoolsDock },
  x: number,
  y: number,
): number {
  const fraction =
    devtools.dock === "bottom"
      ? (devtools.y + devtools.height - y) / (devtools.y + devtools.height - page.y)
      : (devtools.x + devtools.width - x) / (devtools.x + devtools.width - page.x);
  return clampDevtoolsFraction(fraction);
}

type PageRect = ChromeLayout["page"];

function splitForDevtools(
  page: PageRect,
  placement: DevtoolsPlacement | null,
  gap: number,
): { page: PageRect; devtools: (PageRect & { dock: DevtoolsDock }) | null } {
  if (!placement) return { page, devtools: null };
  const fraction = clampDevtoolsFraction(placement.fraction);
  if (placement.dock === "bottom") {
    const devtoolsHeight = Math.round(page.height * fraction);
    const pageHeight = Math.max(1, page.height - devtoolsHeight - gap);
    return {
      page: { ...page, height: pageHeight },
      devtools: {
        x: page.x,
        y: page.y + pageHeight + gap,
        width: page.width,
        height: Math.max(1, devtoolsHeight),
        dock: "bottom",
      },
    };
  }
  const devtoolsWidth = Math.round(page.width * fraction);
  const pageWidth = Math.max(1, page.width - devtoolsWidth - gap);
  return {
    page: { ...page, width: pageWidth },
    devtools: {
      x: page.x + pageWidth + gap,
      y: page.y,
      width: Math.max(1, devtoolsWidth),
      height: page.height,
      dock: "right",
    },
  };
}

export function clampSidePanelWidth(width: number, paneWidth: number): number {
  return Math.round(Math.max(Math.min(paneWidth * 0.2, 240), Math.min(paneWidth * 0.6, width)));
}

function splitSidePanel(page: PageRect, width: number, gap: number): { page: PageRect; sidePanel: PageRect } {
  const panelWidth = clampSidePanelWidth(width, page.width);
  const pageWidth = Math.max(1, page.width - panelWidth - gap);
  return {
    page: { ...page, width: pageWidth },
    sidePanel: { x: page.x + pageWidth + gap, y: page.y, width: panelWidth, height: page.height },
  };
}

export function recordBarHeight(info: EngineInfo): number {
  return Math.round(info.basePx * 4.0);
}

export interface ChromeOptions {
  bare: boolean;
  padded: boolean;
  bordered: boolean;
  rounded: boolean;
  toolbar: boolean;
  tabRow: boolean;
}

export function computeLayout(
  info: EngineInfo,
  scale: number,
  devtools: DevtoolsPlacement | null,
  recordBar: number,
  options: ChromeOptions,
  sidePanelWidth: number | null = null,
): SessionLayout {
  const toolbarRow = Math.round(info.basePx * 2.1);
  const tabRow = options.tabRow && toolbarRow * 2 <= info.height - info.cellHeight;
  const toolbarHeight =
    options.bare || !options.toolbar
      ? 0
      : Math.min(info.height - info.cellHeight, toolbarRow * (tabRow ? 2 : 1));
  const stroke = Math.max(1, Math.round(scale));
  const frame = !options.bare && options.bordered ? stroke : 0;
  const padded = !options.bare && options.padded;
  const pad = padded ? Math.round(info.basePx * 0.45) : frame;
  const padLeft = padded ? Math.round(info.basePx * 0.2) : frame;
  const padBottom = padded ? Math.round(info.basePx * 0.2) : frame;
  const padTop = toolbarHeight > 0 ? 0 : padBottom;
  const chrome: ChromeLayout = {
    width: info.width,
    height: info.height,
    toolbarHeight,
    toolbarRow,
    tabRow,
    recordBarHeight: recordBar,
    contentHeight: Math.max(1, info.height - toolbarHeight - recordBar),
    page: {
      x: padLeft,
      y: toolbarHeight + padTop,
      width: Math.max(1, info.width - padLeft - pad),
      height: Math.max(1, info.height - toolbarHeight - padTop - padBottom - recordBar),
    },
    devtools: null,
    sidePanel: null,
    rem: info.basePx,
    frame,
    stroke,
    radius: !options.bare && options.rounded ? Math.max(2, info.basePx * 0.55 - 1) : 0,
  };
  const gap = Math.max(2, Math.round(info.basePx * 0.25));
  if (sidePanelWidth !== null && !options.bare) {
    const panel = splitSidePanel(chrome.page, sidePanelWidth, gap);
    chrome.page = panel.page;
    chrome.sidePanel = { ...panel.sidePanel, ...snapToCssGrid(panel.sidePanel.width, panel.sidePanel.height, scale) };
  }
  const split = splitForDevtools(chrome.page, devtools, gap);
  chrome.page = { ...split.page, ...snapToCssGrid(split.page.width, split.page.height, scale) };
  chrome.devtools = split.devtools && {
    ...split.devtools,
    ...snapToCssGrid(split.devtools.width, split.devtools.height, scale),
  };
  return {
    chrome,
    surface: { ...chrome.page, scale },
    devtools: chrome.devtools ? { ...chrome.devtools, scale } : null,
  };
}
