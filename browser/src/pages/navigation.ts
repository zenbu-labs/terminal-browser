import { INTERNAL_SCHEME, internalHostOf } from "./internal";

export function addressBarUrl(url: string, replaced: string | null): string {
  const host = replaced ? new URL(replaced).host : internalHostOf(url);
  if (host === "newtab") return "";
  return replaced ? `${INTERNAL_SCHEME}://${host}/` : url;
}
