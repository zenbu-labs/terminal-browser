import type { RefObject } from "react";
import { useRect } from "@zenbu-labs/pixel";
import type { NodeHandle } from "@zenbu-labs/pixel";

export interface Anchor {
  right: number;
  bottom: number;
}

export function useAnchor(anchor: RefObject<NodeHandle | null>, chrome: RefObject<NodeHandle | null>): Anchor | null {
  const rect = useRect(anchor);
  const chromeRect = useRect(chrome);
  if (!anchor.current || !rect || !chromeRect) return null;
  return { right: chromeRect.x + chromeRect.width - (rect.x + rect.width), bottom: rect.y + rect.height };
}

export function alignToAnchor(anchor: Anchor, width: number, chromeWidth: number, margin: number): number {
  return Math.round(Math.max(margin, Math.min(chromeWidth - anchor.right - width, chromeWidth - width - margin)));
}
