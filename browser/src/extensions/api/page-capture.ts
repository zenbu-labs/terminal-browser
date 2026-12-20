import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { LoadedExtension } from "../loaded";
import type { ExtensionService } from "../service";

// fixme: placeholder copy
const TAB_CLOSED = "Cannot find the tab for this request.";
// fixme: placeholder copy
const NOT_ALLOWED = "Don't have permissions required to capture this page.";
// fixme: placeholder copy
const GENERATION_FAILED = "Failed to generate MHTML.";
// fixme: placeholder copy
const TOO_BIG = "The MHTML file generated is too big.";
const WEBSTORE_ORIGINS = new Set(["https://chrome.google.com", "https://chromewebstore.google.com"]);

// Chrome's PermissionsData::CanCaptureVisiblePage with the pageCapture requirement. Pages that need
// activeTab (internal pages, the Web Store) are never allowed, since activeTab isn't granted.
export function canCapturePage(extension: LoadedExtension, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === "file:") return extension.allowsFileAccess;
  if ((parsed.protocol === "http:" || parsed.protocol === "https:") && !WEBSTORE_ORIGINS.has(parsed.origin)) return true;
  return parsed.protocol === "chrome-extension:" && parsed.host === extension.id;
}

export function installPageCapture(service: ExtensionService) {
  service.router.handle(
    "pageCapture.saveAsMHTML",
    async (caller, details) => {
      const { tabId } = details as { tabId: number };
      const ref = service.tabRef(tabId);
      const contents = ref ? service.contentsOf(ref.tab) : null;
      if (!contents || contents.isDestroyed()) throw new Error(TAB_CLOSED);
      if (!canCapturePage(caller.extension, contents.mainFrame.url)) throw new Error(NOT_ALLOWED);
      const file = path.join(os.tmpdir(), `tb-page-capture-${crypto.randomUUID()}.mhtml`);
      try {
        await contents.savePage(file, "MHTML").catch(() => {
          throw new Error(contents.isDestroyed() ? TAB_CLOSED : GENERATION_FAILED);
        });
        const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
        if (size <= 0) throw new Error(GENERATION_FAILED);
        if (size > 2 ** 31 - 1) throw new Error(TOO_BIG);
        return new Uint8Array(fs.readFileSync(file));
      } finally {
        fs.rmSync(file, { force: true });
      }
    },
    { permission: "pageCapture" },
  );
}
