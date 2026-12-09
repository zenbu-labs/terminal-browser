import { useSyncExternalStore } from "react";

let visible = true;
const listeners = new Set<() => void>();

export function publishTerminalVisible(next: boolean): void {
  if (next === visible) return;
  visible = next;
  for (const listener of listeners) listener();
}

export function onTerminalVisibleChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function terminalVisible(): boolean {
  return visible;
}

export function useTerminalVisible(): boolean {
  return useSyncExternalStore(onTerminalVisibleChange, terminalVisible);
}
