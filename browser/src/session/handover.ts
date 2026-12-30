import fs from "node:fs";

import { RELOAD_FILE } from "shared";
import type { HeadlessOptions } from "./session";

export interface Handover {
  key: string;
  restore: string;
  tabIds: number[];
  partition: string | null;
  argv: string[];
  cwd: string;
  headless: HeadlessOptions | null;
  env: Record<string, string>;
}

export type Reopened = Pick<Handover, "key" | "tabIds" | "partition">;

export function writeHandovers(handovers: Handover[]): void {
  fs.writeFileSync(RELOAD_FILE, JSON.stringify(handovers), { mode: 0o600 });
}

export function takeHandovers(): Handover[] {
  try {
    return JSON.parse(fs.readFileSync(RELOAD_FILE, "utf8")) as Handover[];
  } catch {
    return [];
  } finally {
    fs.rmSync(RELOAD_FILE, { force: true });
  }
}
