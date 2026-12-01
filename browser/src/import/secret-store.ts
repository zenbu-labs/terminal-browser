import path from "node:path";

import { findUpwards } from "../assets";

interface NativeSecret {
  outcome: "found" | "missing" | "denied" | "unavailable";
  password?: Buffer | null;
  detail?: string | null;
}

interface NativeModule {
  readKeychainPassword(service: string, account: string): Promise<{ status: number; password?: Buffer | null }>;
  readSecretServicePassword(attributes: Record<string, string>): Promise<NativeSecret>;
  readKwalletPassword(folder: string, key: string): Promise<NativeSecret>;
}

export type StoredSecret =
  | { found: true; password: Buffer }
  | { found: false; reason: "missing" | "denied" | "unavailable"; detail: string };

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

export async function readKeychainPassword(service: string, account: string): Promise<StoredSecret> {
  const { status, password } = await nativeModule().readKeychainPassword(service, account);
  if (status === 0 && password) return { found: true, password };
  const detail = `${service}: ${status}`;
  if (status === ITEM_NOT_FOUND) return { found: false, reason: "missing", detail };
  if (DENIED.includes(status)) return { found: false, reason: "denied", detail };
  return { found: false, reason: "unavailable", detail };
}

function settle(secret: NativeSecret, what: string): StoredSecret {
  if (secret.outcome === "found" && secret.password) return { found: true, password: secret.password };
  const reason = secret.outcome === "found" ? "missing" : secret.outcome;
  return { found: false, reason, detail: secret.detail ? `${what}: ${secret.detail}` : what };
}

export async function readSecretServicePassword(application: string): Promise<StoredSecret> {
  return settle(await nativeModule().readSecretServicePassword({ application }), `Secret Service application=${application}`);
}

export async function readKWalletPassword(folder: string, key: string): Promise<StoredSecret> {
  return settle(await nativeModule().readKwalletPassword(folder, key), `KWallet ${folder}/${key}`);
}
