import { canonicalUrl } from "../canonical-url";
import { INTERNAL_SCHEME } from "../pages/internal";
import { DOC_SCHEME } from "../url";

// Schemes an extension page's window.open may load in a new tab. The tab loads the URL itself,
// so the checks Chromium would make on the page's own navigation are made here instead.
const OPENABLE_SCHEMES = new Set(["http", "https", "about", "blob", "chrome-extension"]);

// The URL to open for window.open or a target=_blank link in an action popup, side panel or
// popup window, or null when an extension page may not open it.
export function extensionWindowOpenUrl(url: string): string | null {
  const target = canonicalUrl(url);
  if (!target || target.scheme === INTERNAL_SCHEME || target.scheme === DOC_SCHEME) return null;
  return OPENABLE_SCHEMES.has(target.scheme) ? target.href : null;
}
