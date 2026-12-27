import type { CommandId } from "shared";
import type { PageMenuItem } from "../ui/types";

export interface PageMenuContext {
  searchEngine: string | null;
  canCopyImage: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  shortcut(id: CommandId): string;
}

const SEARCH_LABEL_MAX = 24;
const SAVEABLE_LINK = /^(https?|file|data|blob):/;

function editShortcut(key: string): string {
  return `${process.platform === "darwin" ? "cmd" : "ctrl"}+${key}`;
}

function item(id: string, label: string, enabled = true, shortcut = ""): PageMenuItem {
  return { id, label, enabled, shortcut };
}

function searchLabel(engine: string | null, selection: string): string {
  const text = selection.replace(/\s+/g, " ");
  const chars = [...text];
  const shown = chars.length > SEARCH_LABEL_MAX ? `${chars.slice(0, SEARCH_LABEL_MAX - 1).join("")}…` : text;
  // fixme: placeholder copy
  return engine ? `Search ${engine} for “${shown}”` : `Search for “${shown}”`;
}

function linkItems(params: Electron.ContextMenuParams): PageMenuItem[] {
  if (!params.linkURL) return [];
  // fixme: placeholder copy
  return [
    item("open-link-tab", "Open link in new tab"),
    ...(SAVEABLE_LINK.test(params.linkURL) ? [item("save-link", "Save link")] : []),
    item("copy-link", "Copy link address"),
  ];
}

function mediaItems(params: Electron.ContextMenuParams, canCopyImage: boolean): PageMenuItem[] {
  const { mediaType, srcURL } = params;
  // fixme: placeholder copy
  if (mediaType === "canvas") return !canCopyImage ? [] : [item("copy-image", "Copy image")];
  if (mediaType !== "image" && mediaType !== "video" && mediaType !== "audio") return [];
  const local = srcURL.startsWith("blob:");
  const image = mediaType === "image";
  const addressable = srcURL !== "" && !local;
  // fixme: placeholder copy
  return [
    ...(image ? [item("copy-image", "Copy image", canCopyImage)] : []),
    ...(addressable ? [item("copy-media-address", `Copy ${mediaType} address`)] : []),
    ...(addressable || (local && image) ? [item("save-media", `Save ${mediaType}`)] : []),
    ...(addressable ? [item("open-media-tab", `Open ${mediaType} in new tab`)] : []),
  ];
}

function textItems(params: Electron.ContextMenuParams, searchEngine: string | null): PageMenuItem[] {
  const { editFlags, isEditable } = params;
  const selection = params.selectionText.trim();
  // fixme: placeholder copy
  return [
    ...(isEditable ? [item("cut", "Cut", editFlags.canCut, editShortcut("x"))] : []),
    ...(isEditable || selection
      ? [item("copy", "Copy", isEditable ? editFlags.canCopy : true, editShortcut("c"))]
      : []),
    ...(isEditable ? [item("paste", "Paste", editFlags.canPaste, editShortcut("v"))] : []),
    ...(isEditable ? [item("select-all", "Select all", editFlags.canSelectAll, editShortcut("a"))] : []),
    ...(selection ? [item("search", searchLabel(searchEngine, selection))] : []),
  ];
}

function navigationItems(context: PageMenuContext): PageMenuItem[] {
  // fixme: placeholder copy
  return [
    item("page.back", "Back", context.canGoBack, context.shortcut("page.back")),
    item("page.forward", "Forward", context.canGoForward, context.shortcut("page.forward")),
    item("page.reload", "Reload", true, context.shortcut("page.reload")),
  ];
}

export function pageMenuGroups(params: Electron.ContextMenuParams, context: PageMenuContext): PageMenuItem[][] {
  const media = mediaItems(params, context.canCopyImage);
  const text = media.length > 0 ? [] : textItems(params, context.searchEngine);
  const groups = [linkItems(params), media, text].filter((group) => group.length > 0);
  return groups.length > 0 ? groups : [navigationItems(context)];
}
