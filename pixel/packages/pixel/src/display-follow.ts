import { screen } from "electron";
import type { Display } from "electron";

import { debug } from "./debug";
import type { Store } from "./react/devtools/store";

export interface DisplayFollower {
  check(source: string): void;
  stop(): void;
}

// With mixed scales there is no telling which display the terminal is on, so a mixed set keeps the scale it had
// last time it was seen, or the current one.
export function followDisplayScale(scale: Store<number>, onChange: (scale: number) => void): DisplayFollower {
  const signature = (displays: Display[]) =>
    displays
      .map((display) => `${display.id}@${display.scaleFactor}`)
      .sort()
      .join(",");
  const known = new Map<string, number>();
  let current = signature(screen.getAllDisplays());
  known.set(current, scale.get());

  const check = (source: string) => {
    const displays = screen.getAllDisplays();
    const next = signature(displays);
    if (next === current) return;
    current = next;
    const factors = new Set(displays.map((display) => display.scaleFactor));
    const target = factors.size === 1 ? [...factors][0] : (known.get(next) ?? scale.get());
    known.set(next, target);
    debug("displays changed", { source, displays: next, from: scale.get(), to: target });
    if (target === scale.get()) return;
    scale.set(target);
    onChange(target);
  };

  const added = () => check("display-added");
  const removed = () => check("display-removed");
  const changed = () => check("display-metrics-changed");
  screen.on("display-added", added);
  screen.on("display-removed", removed);
  screen.on("display-metrics-changed", changed);
  return {
    check,
    stop() {
      screen.off("display-added", added);
      screen.off("display-removed", removed);
      screen.off("display-metrics-changed", changed);
    },
  };
}
