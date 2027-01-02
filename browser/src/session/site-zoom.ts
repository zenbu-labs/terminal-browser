import fs from "node:fs";
import path from "node:path";

import type { SiteZoom } from "@zenbu-labs/pixel";

const SAVE_DELAY_MS = 1000;

// The zoom the user set by hand on each site, without the display correction. Sites not here
// use the default zoom, so a change to the default reaches them.
export class SavedZoom {
  private zoomed = new Map<string, number>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<(site: string) => void>();

  constructor(private readonly file: string | null) {
    if (file) this.load(file);
  }

  get(site: string): number | undefined {
    return this.zoomed.get(site);
  }

  set(site: string, factor: number | null) {
    if (factor === null) {
      if (!this.zoomed.delete(site)) return;
    } else {
      if (this.zoomed.get(site) === factor) return;
      this.zoomed.set(site, factor);
    }
    for (const listener of this.listeners) listener(site);
    this.scheduleSave();
  }

  onChange(listener: (site: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  siteZoom(defaultZoom: () => number): SiteZoom {
    return {
      defaultZoom,
      zoomFor: (site) => this.get(site) ?? defaultZoom(),
      setZoom: (site, factor) => this.set(site, factor),
    };
  }

  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const partial = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(partial, JSON.stringify(Object.fromEntries(this.zoomed)), { mode: 0o600 });
    fs.renameSync(partial, this.file);
  }

  private scheduleSave() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      try {
        this.flush();
      } catch {}
    }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  private load(file: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    for (const [site, factor] of Object.entries(parsed)) {
      if (typeof factor === "number" && Number.isFinite(factor) && factor > 0) this.zoomed.set(site, factor);
    }
  }
}

const stores = new Map<string, SavedZoom>();

export function savedZoomAt(dir: string | null): SavedZoom {
  if (!dir) return new SavedZoom(null);
  const file = path.join(dir, "site-zoom.json");
  let store = stores.get(file);
  if (!store) {
    store = new SavedZoom(file);
    stores.set(file, store);
  }
  return store;
}
