import type { Session, WebContents } from "electron";

const ZOOM_PRESETS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];

export type ZoomDirection = 1 | -1 | 0;


export function stepZoom(contents: WebContents, direction: ZoomDirection): number {
  const factor = nextZoom(contents.getZoomFactor(), direction);
  contents.setZoomFactor(factor);
  return factor;
}

export function nextZoom(current: number, direction: ZoomDirection) {
  if (!direction) return 1;
  if (direction === 1) return ZOOM_PRESETS.find(preset => preset > current * 1.001) ?? ZOOM_PRESETS.at(-1)!;
  return [...ZOOM_PRESETS].reverse().find(preset => preset < current * 0.999) ?? ZOOM_PRESETS[0];
}


export function scaleZoom(contents: WebContents, ratio: number): number {
  const floor = ZOOM_PRESETS[0];
  const ceiling = ZOOM_PRESETS.at(-1)!;
  const exact = contents.getZoomFactor() * ratio;
  const factor = Math.min(ceiling, Math.max(floor, Math.round(exact * 1000) / 1000));
  contents.setZoomFactor(factor);
  return factor;
}


export interface ZoomedPage {
  readonly webContents: WebContents;
  scaleZoom(ratio: number): number;
}

export function zoomHosts(hosts: Iterable<ZoomedPage & { popup: ZoomedPage | null }>, ratio: number) {
  if (ratio === 1) return;
  const zoomed = new Map<Session, Set<string>>();
  for (const host of hosts) {
    if (firstOnSite(zoomed, host.webContents)) host.scaleZoom(ratio);
    if (host.popup && firstOnSite(zoomed, host.popup.webContents)) host.popup.scaleZoom(ratio);
  }
}

// Chromium shares one zoom level between all pages of a site, so zooming each page would compound
function firstOnSite(zoomed: Map<Session, Set<string>>, contents: WebContents): boolean {
  const sites = zoomed.get(contents.session) ?? new Set<string>();
  zoomed.set(contents.session, sites);
  const site = URL.parse(contents.getURL())?.host ?? "";
  if (sites.has(site)) return false;
  sites.add(site);
  return true;
}


export function zoomDirection(key: string): ZoomDirection | null {
  if (key === "=" || key === "+") return 1;
  if (key === "-" || key === "_") return -1;
  if (key === "0") return 0;
  return null;
}

// Chromium remembers zoom per hostname, ignoring the port, or per full URL when there is no hostname
export function zoomSite(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname ? parsed.hostname.replace(/\.$/, "") : parsed.href;
  } catch {
    return url;
  }
}
