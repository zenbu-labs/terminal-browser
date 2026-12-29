import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isExtensionId } from "@zenbu-labs/pixel";
import type { ExtensionInfo } from "@zenbu-labs/pixel";
import { extensionsDeveloperMode, setExtensionsDeveloperMode } from "shared";

import { canonicalUrl, extensionIdOfUrl } from "../canonical-url";
import { browserExtensions, tabOfContents } from "../extensions";
import type { InternalHandlers } from "./internal";
import { notifyPages } from "./internal";

const WEBSTORE_ORIGIN = "https://chromewebstore.google.com";
const ICON_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
};
const MAX_COMPLETIONS = 30;
const sizes = new Map<string, number>();

function fileDataUrl(file: string): string | null {
  const type = ICON_TYPES[path.extname(file).toLowerCase()];
  if (!type) return null;
  try {
    return `data:${type};base64,${fs.readFileSync(file).toString("base64")}`;
  } catch {
    return null;
  }
}

function directorySize(dir: string): number {
  let total = 0;
  const pending = [dir];
  while (pending.length) {
    const current = pending.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile()) {
        try {
          total += fs.statSync(file).size;
        } catch {}
      }
    }
  }
  return total;
}

function cachedSize(summary: ExtensionInfo): number {
  const key = `${summary.path}@${summary.version}`;
  let size = sizes.get(key);
  if (size === undefined) {
    size = directorySize(summary.path);
    sizes.set(key, size);
  }
  return size;
}

function expandHome(input: string): string {
  return input === "~" || input.startsWith("~/") ? path.join(os.homedir(), input.slice(1)) : input;
}

function contractHome(file: string): string {
  const home = os.homedir();
  return file === home ? "~" : file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
}

function completePath(partial: string): string[] {
  const expanded = expandHome(partial || "~/");
  if (!path.isAbsolute(expanded)) return [];
  const endsWithSlash = expanded.endsWith(path.sep);
  const dir = endsWithSlash ? expanded : path.dirname(expanded);
  const prefix = endsWithSlash ? "" : path.basename(expanded);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.name.startsWith(prefix) && (prefix.startsWith(".") || !entry.name.startsWith(".")))
    .filter((entry) => entry.isDirectory() || (entry.isSymbolicLink() && fs.statSync(path.join(dir, entry.name), { throwIfNoEntry: false })?.isDirectory()))
    .map((entry) => `${contractHome(path.join(dir, entry.name))}/`)
    .sort()
    .slice(0, MAX_COMPLETIONS);
}

function visibleErrors({ loadError, errors }: ExtensionInfo): string[] {
  return [...(loadError ? [loadError] : []), ...(extensionsDeveloperMode() ? errors : [])];
}

function asId(value: unknown): string {
  if (typeof value !== "string" || !isExtensionId(value)) throw new Error("Invalid extension id");
  return value;
}

export function extensionsHandlers(): InternalHandlers["extensions"] {
  const extensions = browserExtensions();
  return {
    list: () => ({
      developerMode: extensionsDeveloperMode(),
      extensions: extensions.list().map((extension) => ({
        ...extension,
        icon: extension.icon ? fileDataUrl(extension.icon) : null,
        size: cachedSize(extension),
        path: contractHome(extension.path),
        errors: visibleErrors(extension),
        collectErrors: extensionsDeveloperMode() && extension.collectErrors,
        commands: extensions.commands(extension.id),
      })),
    }),
    setEnabled: (sender, id, enabled) =>
      extensions.setEnabled(asId(id), enabled === true, { windowId: tabOfContents(sender.id)?.window.id ?? null }),
    remove: (_sender, id) => extensions.remove(asId(id)),
    setOnToolbar: (_sender, id, onToolbar) => extensions.setOnToolbar(asId(id), onToolbar === true),
    loadUnpacked: async (_sender, dir) => {
      if (typeof dir !== "string" || !dir.trim()) throw new Error("Invalid path");
      const folder = expandHome(dir.trim());
      if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Folder not found");
      if (!fs.existsSync(path.join(folder, "manifest.json"))) throw new Error("No manifest.json in this folder");
      const { id, name } = await extensions.loadUnpacked(folder);
      return { id, name };
    },
    reload: (_sender, id) => extensions.reload(asId(id)),
    update: async () => (await extensions.update()).filter((result) => result.status !== "failed").length,
    clearErrors: (_sender, id) => extensions.clearErrors(asId(id)),
    setErrorCollection: (_sender, id, on) => extensions.setCollectErrors(asId(id), on === true),
    setUserScriptsAllowed: (_sender, id, allowed) => extensions.setAllowUserScripts(asId(id), allowed === true),
    openUrl: (sender, url) => {
      if (typeof url !== "string") throw new Error("Invalid URL");
      const parsed = canonicalUrl(url);
      const extensionId = extensionIdOfUrl(url);
      if (!parsed || !((extensionId && extensions.get(extensionId)?.loaded) || parsed.origin === WEBSTORE_ORIGIN)) throw new Error("Invalid URL");
      const ref = tabOfContents(sender.id);
      ref?.window.openTabAfter(ref.tab, parsed.href);
    },
    developerMode: () => extensionsDeveloperMode(),
    setDeveloperMode: (_sender, on) => {
      setExtensionsDeveloperMode(on === true);
      notifyPages("extensions");
    },
    completePath: (_sender, partial) => (typeof partial === "string" ? completePath(partial) : []),
    setShortcut: (_sender, id, command, shortcut) => {
      if (typeof command !== "string" || typeof shortcut !== "string") throw new Error("Invalid shortcut");
      extensions.setShortcut(asId(id), command, shortcut);
    },
    openImport: (sender) => tabOfContents(sender.id)?.window.openImport(),
  };
}
