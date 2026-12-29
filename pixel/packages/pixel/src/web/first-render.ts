import type { WebContents } from "electron";

const RENDER_PROBE_WORLD = 1014;
const BLANK_PAGE_WAIT_MS = 1000;
const FIRST_PAINT = `new Promise((resolve) => {
  const settle = () => requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  if (performance.getEntriesByType("paint").length) return settle();
  new PerformanceObserver((_entries, observer) => {
    observer.disconnect();
    settle();
  }).observe({ type: "paint" });
  setTimeout(settle, ${BLANK_PAGE_WAIT_MS});
})`;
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
    .then(() => contents.executeJavaScriptInIsolatedWorld(RENDER_PROBE_WORLD, [{ code: FIRST_PAINT }]))
    .then(
      () => {},
      () => {},
    );
  const limit = new Promise<void>((resolve) => setTimeout(resolve, RENDER_WAIT_LIMIT_MS));
  return Promise.race([rendered, limit]);
}
