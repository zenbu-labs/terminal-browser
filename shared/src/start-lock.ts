import { DatabaseSync } from "node:sqlite";

import { DAEMON_START_LOCK } from "./paths";

const SQLITE_BUSY = 5;

export interface StartLock {
  take(): boolean;
  release(): void;
}

export function daemonStartLock(): StartLock {
  const lock = new DatabaseSync(DAEMON_START_LOCK);
  return {
    take() {
      try {
        lock.exec("BEGIN IMMEDIATE");
        return true;
      } catch (error) {
        if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return false;
        throw error;
      }
    },
    release: () => lock.close(),
  };
}
