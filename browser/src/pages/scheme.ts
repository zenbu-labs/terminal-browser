import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

import { protocol, session as electronSession } from "electron";
import type { Session } from "electron";

import { renderCode } from "./code";
import { decodeText } from "./decode";
import { MAX_CODE_BYTES, codeLanguage } from "./languages";
import { renderMarkdown } from "./markdown";
import { routeInternalPage } from "./routes";
import { DOCUMENT_CSP } from "./style";
import type { Theme } from "../ui/theme";
import { DOC_SCHEME } from "../url";



export const SCHEME = "terminal-browser";
export const START_URL = `${SCHEME}://start`;
export const HOME_URL = "https://terminal-browser.com";

export interface PageContext {
  cwd: string;
  theme: Theme | null;
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
  ".vtt": "text/vtt; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};


export function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
    { scheme: DOC_SCHEME, privileges: { standard: true, secure: true, stream: true } },
  ]);
}

function startedByWebContent(request: Request): boolean {
  const initiator = (request as { initiatorOrigin?: string }).initiatorOrigin;
  return initiator !== undefined && !initiator.startsWith(`${SCHEME}://`);
}

export function mayReadDocuments(request: Request): boolean {
  const initiator = (request as { initiatorOrigin?: string }).initiatorOrigin;
  return initiator === undefined || initiator === "null" || initiator === `${DOC_SCHEME}://file`;
}

let pageContext: (() => PageContext) | null = null;

export function servePages(context: () => PageContext) {
  pageContext = context;
  servePagesIn(electronSession.defaultSession);
}

export function servePagesIn(session: Session) {
  const context = () => {
    if (!pageContext) throw new Error("pages are not being served yet");
    return pageContext();
  };
  session.protocol.handle(SCHEME, async (request) => {
    if (startedByWebContent(request)) return new Response("", { status: 403 });
    return routeInternalPage(new URL(request.url), context(), session === electronSession.defaultSession);
  });
  session.protocol.handle(DOC_SCHEME, async (request) => {
    if (!mayReadDocuments(request)) return new Response("", { status: 403 });
    const url = new URL(request.url);
    return serveDocument(decodeURIComponent(url.pathname), request.headers, context().theme);
  });
}

const DOC_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; frame-src https: http: data:; object-src 'none'";

async function serveDocument(file: string, request: Headers, theme: Theme | null): Promise<Response> {
  try {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) return new Response("", { status: 404 });
    const extension = path.extname(file).toLowerCase();
    if (extension === ".md" || extension === ".markdown") {
      const source = await fs.promises.readFile(file, "utf8");
      return page(await renderMarkdown(source, path.basename(file), theme));
    }
    const language = request.get("accept")?.includes("text/html") ? codeLanguage(file) : null;
    if (language && stat.size <= MAX_CODE_BYTES) {
      const source = decodeText(await fs.promises.readFile(file));
      if (source !== null) {
        return page(await renderCode(source, path.basename(file), language, theme));
      }
    }
    const headers: Record<string, string> = {
      "content-security-policy": DOC_CSP,
      "content-type":
        language && !(await isBinary(file))
          ? "text/plain; charset=utf-8"
          : (CONTENT_TYPES[extension] ?? "application/octet-stream"),
      "accept-ranges": "bytes",
    };
    const range = request.get("range");
    const bytes = range ? byteRange(range, stat.size) : null;
    if (bytes === "unsatisfiable") {
      return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${stat.size}` } });
    }
    const [start, end] = bytes ?? [0, stat.size - 1];
    if (bytes) headers["content-range"] = `bytes ${start}-${end}/${stat.size}`;
    headers["content-length"] = String(Math.max(0, end - start + 1));
    const body = stat.size === 0 ? null : (Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream);
    return new Response(body, { status: bytes ? 206 : 200, headers });
  } catch {
    return new Response("", { status: 404 });
  }
}

async function isBinary(file: string): Promise<boolean> {
  const handle = await fs.promises.open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8192), 0, 8192, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}

function page(markup: string): Response {
  return new Response(markup, {
    headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": DOCUMENT_CSP },
  });
}

function byteRange(header: string, size: number): [number, number] | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (match[1] && match[2] && Number(match[1]) > Number(match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start >= size || start > end ? "unsatisfiable" : [start, end];
}

export function html(markup: string): Response {
  return new Response(markup, { headers: { "content-type": "text/html; charset=utf-8" } });
}

export function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
}
