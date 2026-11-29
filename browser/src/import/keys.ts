import { chromiumKey } from "./chromium";
import type { KeyCandidates } from "./chromium";
import { ImportError } from "./cookie";
import { readKeychainPassword, readKWalletPassword, readSecretServicePassword } from "./secret-store";
import type { StoredSecret } from "./secret-store";
import type { KeychainItem, KeySource } from "./sources";

const PEANUTS = chromiumKey("peanuts", 1);
const EMPTY_PASSWORD = chromiumKey("", 1);

async function keychainPassword(items: KeychainItem[]): Promise<Buffer> {
  for (const item of items) {
    const secret = await readKeychainPassword(item.service, item.account);
    if (secret.found) return secret.password;
    if (secret.reason === "denied") throw new ImportError("keyDenied", secret.detail);
    if (secret.reason === "unavailable") throw new ImportError("keyUnavailable", secret.detail);
  }
  throw new ImportError("keyMissing", items.map((item) => item.service).join(", "));
}

function keychainKeys(items: KeychainItem[]): KeyCandidates {
  let password: Promise<Buffer> | null = null;
  return async function* (tag) {
    password ??= keychainPassword(items);
    yield chromiumKey(await password, 1003, tag === "v10" ? "saltysalt" : "pepper");
    throw new ImportError("wrongKey");
  };
}

function onKde(): boolean {
  return (process.env.XDG_CURRENT_DESKTOP ?? "").split(":").includes("KDE") || process.env.KDE_FULL_SESSION === "true";
}

function keyringFailure(misses: StoredSecret[], foundAny: boolean): ImportError {
  const reasons = misses.flatMap((miss) => (miss.found ? [] : [miss]));
  const detail = reasons.map((miss) => miss.detail).join("; ");
  if (reasons.some((miss) => miss.reason === "denied")) return new ImportError("keyDenied", detail);
  if (foundAny) return new ImportError("wrongKey", detail);
  if (reasons.some((miss) => miss.reason === "unavailable")) return new ImportError("keyUnavailable", detail);
  return new ImportError("keyMissing", detail);
}

function keyringKeys(source: Extract<KeySource, { kind: "keyring" }>): KeyCandidates {
  const secretService = source.applications.map((application) => () => readSecretServicePassword(application));
  const kwallet = source.kwallet.map((entry) => () => readKWalletPassword(entry.folder, entry.key));
  const reads = onKde() ? [...kwallet, ...secretService] : [...secretService, ...kwallet];
  return async function* (tag) {
    const misses: StoredSecret[] = [];
    let foundAny = false;
    if (tag === "v10") yield PEANUTS;
    else {
      for (const read of reads) {
        const secret = await read();
        if (!secret.found) {
          misses.push(secret);
          continue;
        }
        foundAny = true;
        yield chromiumKey(secret.password, 1);
      }
    }
    // Chromium itself retries every value with a key derived from an empty password.
    yield EMPTY_PASSWORD;
    throw keyringFailure(misses, foundAny);
  };
}

export function chromiumKeys(source: KeySource): KeyCandidates {
  if (source.kind === "keychain") return keychainKeys(source.items);
  if (source.kind === "keyring") return keyringKeys(source);
  return async function* () {
    throw new ImportError("keyMissing");
  };
}
