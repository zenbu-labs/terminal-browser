import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { splitLineAnchor } from "shared";

import { MAX_CODE_BYTES, codeLanguage } from "./pages/languages";

// local files are served through this scheme so markdown can be rendered and
// html previews can be sandboxed
export const DOC_SCHEME = "terminal-browser-file";

export function documentUrl(file: string): string {
  return `${DOC_SCHEME}://file${file.split(path.sep).map(encodeURIComponent).join("/")}`;
}

function localFile(input: string, cwd?: string): { file: string; anchor: string } | null {
  const whole = existingPath(input, cwd);
  if (whole) return { file: whole, anchor: "" };
  const { file, anchor } = splitLineAnchor(input);
  const target = anchor ? existingPath(file, cwd) : null;
  return target ? { file: target, anchor } : null;
}

export function namesLocalFile(text: string, cwd: string | undefined): boolean {
  return localFile(text.trim(), cwd) !== null;
}

function existingPath(input: string, cwd?: string): string | null {
  const expanded =
    input === "~" || input.startsWith("~/") ? path.join(os.homedir(), input.slice(1)) : input;
  let absolute: string | null = null;
  if (path.isAbsolute(expanded)) absolute = expanded;
  else if (cwd && /^\.\.?(?:\/|$)/.test(expanded)) absolute = path.resolve(cwd, expanded);
  if (!absolute) return null;
  return fs.existsSync(absolute) ? absolute : null;
}

export function hasScheme(text: string): boolean {
  const trimmed = text.trim();
  return HAS_AUTHORITY.test(trimmed) || SCHEMES_WITHOUT_HOST.test(trimmed);
}

export type SearchUrl = (query: string) => string;

export function searchUrlFor(template: string): SearchUrl {
  return (query) => {
    const encoded = encodeURIComponent(query);
    return template.includes("%s") ? template.split("%s").join(encoded) : `${template}${encoded}`;
  };
}

export function searchOrUrl(text: string, cwd: string | undefined, search: SearchUrl): string {
  const trimmed = text.trim();
  if (hasScheme(trimmed)) return trimmed;
  if (localFile(trimmed, cwd)) return trimmed;
  if (!trimmed.includes(" ") && trimmed.includes(".")) return trimmed;
  if (/^[\w-]+:\d+(\/.*)?$/.test(trimmed)) return trimmed;
  return search(trimmed);
}

export function normalizeUrl(value: string, cwd: string | undefined, search: SearchUrl): string {
  const input = value.trim();
  if (!input) return "about:blank";
  if (hasScheme(input)) {
    try {
      const url = new URL(input);
      if (url.protocol === "chrome:" && CHROME_PAGES.has(url.hostname)) {
        return `terminal-browser://${url.hostname}${url.pathname}${url.search}${url.hash}`;
      }
      if (url.protocol === "file:" && isRenderedFile(fileURLToPath(url))) {
        return `${documentUrl(fileURLToPath(url))}${url.search}${url.hash}`;
      }
      return url.toString();
    } catch {}
  }
  const local = localFile(input, cwd);
  if (local) {
    const url = isRenderedFile(local.file) ? documentUrl(local.file) : pathToFileURL(local.file).toString();
    return `${url}${local.anchor}`;
  }
  if (/^[\w.-]+(?::\d+)?(?:\/.*)?$/.test(input)) {
    const host = input.split(/[:/]/)[0].toLowerCase();
    const scheme = host === "localhost" || host === "127.0.0.1" ? "http" : "https";
    return new URL(`${scheme}://${input}`).toString();
  }
  return search(input);
}

export const CHROME_PAGES = new Set(["extensions", "newtab"]);
const MARKDOWN = /\.(?:md|markdown)$/i;
const HAS_AUTHORITY = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCHEMES_WITHOUT_HOST = /^(?:data|mailto|tel|about|blob|chrome|view-source):/i;

export function displayUrl(url: string): string {
  if (!url) return "about:blank";
  if (url.startsWith("file://")) return homeRelative(url);
  if (url.startsWith(`${DOC_SCHEME}://`)) return homeRelative(`file://${url.slice(`${DOC_SCHEME}://file`.length)}`);
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

function homeRelative(url: string): string {
  try {
    const file = fileURLToPath(url);
    const home = os.homedir();
    if (file === home) return "~";
    return file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
  } catch {
    return url;
  }
}

function isRenderedFile(file: string): boolean {
  const markdown = MARKDOWN.test(file);
  if (!markdown && !codeLanguage(file)) return false;
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() === true && (markdown || stat.size <= MAX_CODE_BYTES);
}

export function isRenderedDocument(url: string): boolean {
  if (!url.startsWith(`${DOC_SCHEME}://`)) return false;
  const file = url.split(/[?#]/)[0];
  return MARKDOWN.test(file) || codeLanguage(file) !== null;
}

export function isLocalhost(url: string): boolean {
  if (!/^https?:/i.test(url)) return false;
  try {
    return /^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\])$/.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function urlHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
