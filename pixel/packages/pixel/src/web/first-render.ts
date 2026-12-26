import type { WebContents } from "electron";

const RENDER_PROBE_WORLD = 1014;
const NEXT_RENDER = "new Promise((resolve) => requestAnimationFrame(() => resolve()))";
export const RENDER_WAIT_LIMIT_MS = 4000;

export function untilFirstDocument(contents: WebContents): Promise<void> {
  return new Promise((resolve) => {
    const settle = (...args: unknown[]) => {
      contents.off("did-navigate", settle);
      contents.off("did-stop-loading", settle);
      contents.off("destroyed", settle);
      resolve();
    };
    contents.on("did-navigate", settle);
    contents.on("did-stop-loading", settle);
    contents.on("destroyed", settle);
  });
}

export function untilRendered(contents: WebContents): Promise<void> {
  if (contents.isDestroyed()) return Promise.resolve();
  const rendered = Promise.resolve()
    .then(() => contents.executeJavaScriptInIsolatedWorld(RENDER_PROBE_WORLD, [{ code: NEXT_RENDER }]))
    .then(
      () => {},
      () => {},
    );
  const limit = new Promise<void>((resolve) => setTimeout(resolve, RENDER_WAIT_LIMIT_MS));
  return Promise.race([rendered, limit]);
}
