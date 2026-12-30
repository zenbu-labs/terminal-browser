import type { Manifest } from "./manifest";
import { manifestAction, pickIcon, resolveExtensionPath } from "./manifest";

export function extensionIcon(extension: { path: string; manifest: Manifest }, size: number): string | null {
  const { manifest } = extension;
  const relative = pickIcon(manifestAction(manifest)?.default_icon, size) ?? pickIcon(manifest.icons, size);
  return relative ? resolveExtensionPath(extension.path, relative) : null;
}
