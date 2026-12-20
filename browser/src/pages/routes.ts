import { canonicalUrl } from "../canonical-url";
import { escape } from "./scheme";
import type { PageContext } from "./scheme";
import { pageHtml } from "./shell";
import { renderStartPage } from "./start";

// Pages drawn in the browser by a script from pages/client/<host>.js; each talks to its INTERNAL_API handlers.
const CLIENT_PAGES = {
  // fixme: placeholder copy
  extensions: "Extensions",
} as const;

// fixme: placeholder copy
const NOT_FOUND = "Not found";

export function routeInternalPage(url: URL, context: PageContext): Response | Promise<Response> {
  const host = canonicalUrl(url.href)?.host ?? url.host;
  if (host === "start" || host === "newtab") return renderStartPage(url, context);
  if (Object.prototype.hasOwnProperty.call(CLIENT_PAGES, host)) {
    const page = host as keyof typeof CLIENT_PAGES;
    return pageHtml({ title: CLIENT_PAGES[page], theme: context.theme, script: page });
  }
  return pageHtml({
    title: NOT_FOUND,
    theme: context.theme,
    // fixme: placeholder copy
    body: `<main><header><h1>${escape(url.href)}</h1></header><p class="muted">This page doesn't exist.</p></main>`,
  });
}
