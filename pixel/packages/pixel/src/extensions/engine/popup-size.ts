import type { WebContents } from "electron";

import type { SurfaceState } from "../link";

type Size = { width: number; height: number };

const SMALLEST: Size = { width: 25, height: 25 };
const FIRST_SIZE_TIMEOUT_MS = 1500;
const CONTENT_POLL_MS = 50;
const CONTENT_TIMEOUT_MS = 1500;
const OVERFLOW_POLL_MS = 100;
const SHRINK_SLACK = 2;
const MEASURE_WORLD = 1999;
const HAS_CONTENT = `(() => {
  const body = document.body;
  if (document.readyState === "loading" || !body) return false;
  const box = body.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return false;
  const shown = (element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const media = [...body.querySelectorAll("img, svg, canvas, video, input, button, select, textarea, iframe")];
  const text = [...body.querySelectorAll("*")].filter((element) =>
    [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim()),
  );
  if (!media.some(shown) && !text.some(shown)) return false;
  return !document.getAnimations().some(
    (animation) => animation.playState === "running" && animation.effect?.getComputedTiming().iterations !== Infinity,
  );
})()`;
const MEASURE = `(() => {
  const root = document.documentElement;
  const body = document.body;
  const right = body ? body.getBoundingClientRect().right + parseFloat(getComputedStyle(body).marginRight) : innerWidth;
  return [innerWidth, innerHeight, root.clientWidth, root.clientHeight, root.scrollWidth, root.scrollHeight, right, root.getBoundingClientRect().height];
})()`;

export function measurePopup(contents: WebContents, report: (state: SurfaceState) => void) {
  let size: Size | null = null;
  let hasContent = false;
  let contentTimer: ReturnType<typeof setInterval> | null = null;
  let contentLimit: ReturnType<typeof setTimeout> | null = null;

  const run = (code: string): Promise<unknown> =>
    contents.isDestroyed()
      ? Promise.resolve(null)
      : contents.executeJavaScriptInIsolatedWorld(MEASURE_WORLD, [{ code }]).catch(() => null);

  const foundContent = () => {
    if (contentTimer) clearInterval(contentTimer);
    if (contentLimit) clearTimeout(contentLimit);
    if (hasContent || !size) return;
    hasContent = true;
    report({ ...size, hasContent });
  };
  const lookForContent = async () => {
    if (await run(HAS_CONTENT)) foundContent();
  };

  const apply = (width: number, height: number) => {
    if (size?.width === width && size.height === height) return;
    const first = size === null;
    size = { width, height };
    report({ ...size, hasContent });
    if (!first) return;
    contentTimer = setInterval(() => void lookForContent(), CONTENT_POLL_MS);
    contentLimit = setTimeout(foundContent, CONTENT_TIMEOUT_MS);
  };

  const measure = async () => {
    const measured = (await run(MEASURE)) as number[] | null;
    if (!measured) return null;
    const [innerWidth, innerHeight, clientWidth, clientHeight, scrollWidth, scrollHeight, contentWidth, contentHeight] = measured;
    return { innerWidth, innerHeight, clientWidth, clientHeight, scrollWidth, scrollHeight, contentWidth, contentHeight };
  };

  const preferred = async (next: Size) => {
    const now = await measure();
    if (now && now.scrollHeight > now.innerHeight) {
      apply(next.width - (now.innerWidth - now.clientWidth), Math.max(next.height, now.scrollHeight));
    } else apply(next.width, next.height);
  };

  const overflow = async () => {
    const now = await measure();
    if (!now) return;
    if (now.scrollWidth <= now.clientWidth && now.scrollHeight <= now.clientHeight) {
      if (!size) return;
      const width = Math.ceil(now.contentWidth);
      const height = Math.ceil(now.contentHeight);
      apply(
        now.innerWidth - width > SHRINK_SLACK ? width : size.width,
        now.innerHeight - height > SHRINK_SLACK ? height : size.height,
      );
      return;
    }
    const needed = (content: number, viewport: number) => (content >= viewport ? content + (content === viewport ? 1 : 0) : 0);
    apply(
      Math.max(size?.width ?? 0, needed(now.scrollWidth, now.innerWidth)),
      Math.max(size?.height ?? 0, needed(now.scrollHeight, now.innerHeight)),
    );
  };

  contents.on("preferred-size-changed", (_event, next) => void preferred(next));
  const poll = setInterval(() => void overflow(), OVERFLOW_POLL_MS);
  const fallback = setTimeout(() => {
    if (!size) apply(SMALLEST.width, SMALLEST.height);
  }, FIRST_SIZE_TIMEOUT_MS);
  contents.once("destroyed", () => {
    clearInterval(poll);
    clearTimeout(fallback);
    if (contentTimer) clearInterval(contentTimer);
    if (contentLimit) clearTimeout(contentLimit);
  });
}
