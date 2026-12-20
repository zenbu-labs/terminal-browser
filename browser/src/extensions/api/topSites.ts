import { recentUrlsAt } from "../../session/recent-urls";
import type { ExtensionService } from "../service";

const TOP_SITES = 10;

// The most visited pages from the address bar's own visit counts.
export function installTopSites(service: ExtensionService) {
  service.router.handle(
    "topSites.get",
    () =>
      [...recentUrlsAt(service.session.storagePath).all()]
        .filter((entry) => /^https?:/.test(entry.url))
        .sort((a, b) => b.visits - a.visits || b.lastVisit - a.lastVisit)
        .slice(0, TOP_SITES)
        .map((entry) => ({ url: entry.url, title: entry.title || entry.url })),
    { permission: "topSites" },
  );
}
