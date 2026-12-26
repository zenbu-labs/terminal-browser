import { canonicalUrl } from "../canonical-url";
import { INTERNAL_SCHEME } from "../pages/internal";
import { DOC_SCHEME } from "../url";

const OPENABLE_SCHEMES = new Set(["http", "https", "about", "blob", "chrome-extension"]);

export function extensionWindowOpenUrl(url: string): string | null {
  const target = canonicalUrl(url);
  if (!target || target.scheme === INTERNAL_SCHEME || target.scheme === DOC_SCHEME) return null;
  return OPENABLE_SCHEMES.has(target.scheme) ? target.href : null;
}
