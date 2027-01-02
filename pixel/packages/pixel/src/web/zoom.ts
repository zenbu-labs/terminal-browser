const ZOOM_PRESETS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];

export type ZoomDirection = 1 | -1 | 0;

export function clampZoom(factor: number): number {
  return Math.min(ZOOM_PRESETS.at(-1)!, Math.max(ZOOM_PRESETS[0], Math.round(factor * 1000) / 1000));
}

export function nextZoom(current: number, direction: ZoomDirection) {
  if (!direction) return 1;
  if (direction === 1) return ZOOM_PRESETS.find(preset => preset > current * 1.001) ?? ZOOM_PRESETS.at(-1)!;
  return [...ZOOM_PRESETS].reverse().find(preset => preset < current * 0.999) ?? ZOOM_PRESETS[0];
}

// The zoom an app wants for each site, before the page zoom that corrects for the display scale.
// Chromium saves the last factor of each site to disk, display correction included, so pixel
// sets the factor itself on each navigation and does not rely on what Chromium saved.
export interface SiteZoom {
  defaultZoom(): number;
  zoomFor(site: string): number;
  // null: go back to the default
  setZoom(site: string, factor: number | null): void;
}

export function memorySiteZoom(defaultZoom = 1): SiteZoom {
  const zoomed = new Map<string, number>();
  return {
    defaultZoom: () => defaultZoom,
    zoomFor: (site) => zoomed.get(site) ?? defaultZoom,
    setZoom: (site, factor) => {
      if (factor === null) zoomed.delete(site);
      else zoomed.set(site, factor);
    },
  };
}

export function zoomHosts(hosts: Iterable<{ scaleZoom(ratio: number): void }>, ratio: number) {
  if (ratio === 1) return;
  for (const host of new Set(hosts)) host.scaleZoom(ratio);
}

export function zoomDirection(key: string): ZoomDirection | null {
  if (key === "=" || key === "+") return 1;
  if (key === "-" || key === "_") return -1;
  if (key === "0") return 0;
  return null;
}

// Sites share a zoom as in Chromium: per hostname, ignoring the port, or per full URL when there is no hostname
export function zoomSite(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname ? parsed.hostname.replace(/\.$/, "") : parsed.href;
  } catch {
    return url;
  }
}
