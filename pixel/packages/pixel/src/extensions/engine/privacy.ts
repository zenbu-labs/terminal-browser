import { API_SPEC } from "./protocol";
import type { ExtensionService } from "./service";

const permission = "privacy";
const SCOPES = new Set(["regular", "regular_only", "incognito_persistent", "incognito_session_only"]);
const INCOGNITO_ERROR = "You do not have permission to access incognito preferences.";

type RegularScope = "regular" | "regular_only";

interface ScopedOverride {
  regular?: boolean;
  regular_only?: boolean;
}

interface SettingState {
  value: boolean;
  levelOfControl: chrome.types.LevelOfControl;
}

const DEFAULTS: Record<string, boolean> = Object.fromEntries(
  Object.keys(API_SPEC.privacy.settings).map((key) => [key, false]),
);

function settingKey(raw: unknown): string {
  if (typeof raw !== "string" || !Object.hasOwn(DEFAULTS, raw)) {
    throw new Error(`Unknown privacy setting: ${String(raw)}.`);
  }
  return raw;
}

function regularScope(scope: unknown): RegularScope {
  if (scope === undefined || scope === "regular") return "regular";
  if (typeof scope !== "string" || !SCOPES.has(scope)) throw new Error(`Invalid scope: ${String(scope)}.`);
  if (scope === "incognito_persistent" || scope === "incognito_session_only") throw new Error(INCOGNITO_ERROR);
  return "regular_only";
}

function effectiveValue(entry: ScopedOverride): boolean | undefined {
  return entry.regular_only !== undefined ? entry.regular_only : entry.regular;
}

export class PrivacyStore {
  private readonly overrides = new Map<string, Map<string, ScopedOverride>>();
  private readonly ranks = new Map<string, [number, number]>();

  constructor(private readonly service: ExtensionService) {}

  private rankOf(extensionId: string): [number, number] {
    const extension = this.service.loaded.get(extensionId);
    if (extension) {
      let position = 0;
      for (const id of this.service.loaded.keys()) {
        if (id === extensionId) break;
        position++;
      }
      const rank: [number, number] = [extension.record?.installedAt ?? 0, position];
      this.ranks.set(extensionId, rank);
      return rank;
    }
    return this.ranks.get(extensionId) ?? [0, -1];
  }

  private outranks(a: string, b: string): boolean {
    const [aTime, aPos] = this.rankOf(a);
    const [bTime, bPos] = this.rankOf(b);
    return aTime !== bTime ? aTime > bTime : aPos > bPos;
  }

  private winnerFrom(entries: Map<string, ScopedOverride> | undefined): { id: string; value: boolean } | null {
    if (!entries) return null;
    let best: { id: string; value: boolean } | null = null;
    for (const [id, entry] of entries) {
      const value = effectiveValue(entry);
      if (value === undefined) continue;
      if (!best || this.outranks(id, best.id)) best = { id, value };
    }
    return best;
  }

  private stateWith(
    extensionId: string,
    owner: { id: string; value: boolean } | null,
    fallback: boolean,
  ): SettingState {
    if (!owner) return { value: fallback, levelOfControl: "controllable_by_this_extension" };
    if (owner.id === extensionId) return { value: owner.value, levelOfControl: "controlled_by_this_extension" };
    return {
      value: owner.value,
      levelOfControl: this.outranks(extensionId, owner.id) ? "controllable_by_this_extension" : "controlled_by_other_extensions",
    };
  }

  private statesFor(owner: { id: string; value: boolean } | null, fallback: boolean): Map<string, SettingState> {
    const states = new Map<string, SettingState>();
    for (const extension of this.service.loaded.values()) {
      if (extension.hasApiPermission(permission)) states.set(extension.id, this.stateWith(extension.id, owner, fallback));
    }
    return states;
  }

  private broadcastDiff(key: string, before: Map<string, SettingState>, afterOwner: { id: string; value: boolean } | null, fallback: boolean) {
    this.service.broadcast("privacy.onChange", (extension) => {
      if (!extension.hasApiPermission(permission)) return null;
      const previous = before.get(extension.id);
      const next = this.stateWith(extension.id, afterOwner, fallback);
      if (previous && previous.value === next.value && previous.levelOfControl === next.levelOfControl) return null;
      return [key, next];
    });
  }

  private resolveDefault(key: string): boolean | Promise<boolean> {
    const raw = this.service.app?.privacyDefault?.(key);
    if (raw instanceof Promise) return raw.then((value) => (typeof value === "boolean" ? value : DEFAULTS[key]));
    return typeof raw === "boolean" ? raw : DEFAULTS[key];
  }

  async get(extensionId: string, key: unknown, raw: unknown): Promise<SettingState> {
    const name = settingKey(key);
    const details = (raw ?? {}) as chrome.types.ChromeSettingGetDetails;
    if (details.incognito) throw new Error(INCOGNITO_ERROR);
    const fallback = await this.resolveDefault(name);
    return this.stateWith(extensionId, this.winnerFrom(this.overrides.get(name)), fallback);
  }

  async set(extensionId: string, key: unknown, raw: unknown): Promise<void> {
    const name = settingKey(key);
    const details = (raw ?? {}) as chrome.types.ChromeSettingSetDetails<boolean>;
    const scope = regularScope(details.scope);
    if (typeof details.value !== "boolean") throw new Error("Invalid value for privacy setting.");
    const fallback = await this.resolveDefault(name);
    const beforeOwner = this.winnerFrom(this.overrides.get(name));
    const before = this.statesFor(beforeOwner, fallback);
    let entries = this.overrides.get(name);
    if (!entries) this.overrides.set(name, (entries = new Map()));
    const current = entries.get(extensionId) ?? {};
    current[scope] = details.value;
    entries.set(extensionId, current);
    this.rankOf(extensionId);
    const afterOwner = this.winnerFrom(entries);
    this.broadcastDiff(name, before, afterOwner, fallback);
    this.service.changed?.();
  }

  async clear(extensionId: string, key: unknown, raw: unknown): Promise<void> {
    const name = settingKey(key);
    const details = (raw ?? {}) as chrome.types.ChromeSettingClearDetails;
    const scope = regularScope(details.scope);
    const entries = this.overrides.get(name);
    const current = entries?.get(extensionId);
    if (!current || current[scope] === undefined) return;
    const fallback = await this.resolveDefault(name);
    const beforeOwner = this.winnerFrom(entries);
    const before = this.statesFor(beforeOwner, fallback);
    delete current[scope];
    if (current.regular === undefined && current.regular_only === undefined) entries!.delete(extensionId);
    if (entries!.size === 0) this.overrides.delete(name);
    const afterOwner = this.winnerFrom(this.overrides.get(name));
    this.broadcastDiff(name, before, afterOwner, fallback);
    this.service.changed?.();
  }

  extensionUnloaded(extensionId: string) {
    const affected: { key: string; beforeOwner: { id: string; value: boolean } | null; afterOwner: { id: string; value: boolean } | null }[] = [];
    for (const [key, entries] of [...this.overrides]) {
      if (!entries.has(extensionId)) continue;
      const beforeOwner = this.winnerFrom(entries);
      entries.delete(extensionId);
      if (entries.size === 0) this.overrides.delete(key);
      const afterOwner = this.winnerFrom(this.overrides.get(key));
      affected.push({ key, beforeOwner, afterOwner });
    }
    if (affected.length === 0) {
      this.ranks.delete(extensionId);
      return;
    }
    this.service.changed?.();
    const pending: Promise<void>[] = [];
    for (const { key, beforeOwner, afterOwner } of affected) {
      const resolved = this.resolveDefault(key);
      if (resolved instanceof Promise) {
        pending.push(
          resolved.then((fallback) => {
            const before = this.statesFor(beforeOwner, fallback);
            this.broadcastDiff(key, before, afterOwner, fallback);
          }),
        );
      } else {
        const before = this.statesFor(beforeOwner, resolved);
        this.broadcastDiff(key, before, afterOwner, resolved);
      }
    }
    if (pending.length > 0) void Promise.all(pending).finally(() => this.ranks.delete(extensionId));
    else this.ranks.delete(extensionId);
  }

  snapshot(): Record<string, boolean> {
    const result: Record<string, boolean> = {};
    for (const [key, entries] of this.overrides) {
      const winner = this.winnerFrom(entries);
      if (winner) result[key] = winner.value;
    }
    return result;
  }
}
