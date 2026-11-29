export type SameSite = "unspecified" | "no_restriction" | "lax" | "strict";

export interface SourceCookie {
  host: string;
  hostOnly: boolean;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: SameSite;
  expires: number | null;
  created: number | null;
  lastAccess: number | null;
  partitioned: boolean;
}

export type SkipReason = "expired" | "partitioned" | "undecryptable" | "invalid" | "antiBot";

export interface SourceRead {
  cookies: SourceCookie[];
  skipped: Partial<Record<SkipReason, number>>;
}

export type ImportFailure =
  | "fullDiskAccess"
  | "keychainDenied"
  | "keychainMissing"
  | "keychainUnavailable"
  | "wrongKey"
  | "unreadable"
  | "busy";

export class ImportError extends Error {
  constructor(
    readonly failure: ImportFailure,
    detail?: string,
  ) {
    super(detail ? `${failure}: ${detail}` : failure);
  }
}

export function countSkip(skipped: Partial<Record<SkipReason, number>>, reason: SkipReason, by = 1): void {
  skipped[reason] = (skipped[reason] ?? 0) + by;
}

export function bareHost(domain: string): string {
  return domain.replace(/^\.+/, "").toLowerCase();
}
