import path from "node:path";

import { findUpwards } from "../assets";

interface NativeModule {
  readKeychainPassword(service: string, account: string): Promise<{ status: number; password?: Buffer | null }>;
}

export type KeychainPassword =
  | { found: true; password: Buffer }
  | { found: false; reason: "missing" | "denied" | "unavailable"; status: number };

const MODULE = path.join("native", "dist", "terminal-browser.node");
const ITEM_NOT_FOUND = -25300;
const DENIED = [-128, -25293];

let loaded: NativeModule | null = null;

function nativeModule(): NativeModule {
  if (loaded) return loaded;
  const file = findUpwards(MODULE);
  if (!file) throw new Error(`${MODULE} is missing; run pnpm --filter terminal-browser-native build`);
  loaded = require(file) as NativeModule;
  return loaded;
}

export async function readKeychainPassword(service: string, account: string): Promise<KeychainPassword> {
  const { status, password } = await nativeModule().readKeychainPassword(service, account);
  if (status === 0 && password) return { found: true, password };
  if (status === ITEM_NOT_FOUND) return { found: false, reason: "missing", status };
  if (DENIED.includes(status)) return { found: false, reason: "denied", status };
  return { found: false, reason: "unavailable", status };
}
