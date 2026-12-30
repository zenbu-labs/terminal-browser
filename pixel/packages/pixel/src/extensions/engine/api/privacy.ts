import { API_SPEC } from "../protocol";
import type { ExtensionService } from "../service";

const permission = "privacy";
const SCOPES = new Set(["regular", "regular_only", "incognito_persistent", "incognito_session_only"]);
const INCOGNITO_ERROR = "You do not have permission to access incognito preferences.";

const DEFAULTS: Record<string, boolean> = Object.fromEntries(
  Object.keys(API_SPEC.privacy.settings).map((key) => [key, false]),
);

interface SettingState {
  value: boolean;
  levelOfControl: chrome.types.LevelOfControl;
}

function settingKey(raw: unknown): string {
  if (typeof raw !== "string" || !Object.hasOwn(DEFAULTS, raw)) {
    throw new Error(`Unknown privacy setting: ${String(raw)}.`);
  }
  return raw;
}

function checkScope(scope: unknown) {
  if (scope === undefined) return;
  if (typeof scope !== "string" || !SCOPES.has(scope)) throw new Error(`Invalid scope: ${String(scope)}.`);
  if (scope === "incognito_persistent" || scope === "incognito_session_only") throw new Error(INCOGNITO_ERROR);
}

export function installPrivacy(service: ExtensionService) {
  const { router } = service;
  const overrides = new Map<string, Map<string, boolean>>();

  const stateFor = (extensionId: string, key: string): SettingState => {
    const entries = overrides.get(key);
    let owner: [string, boolean] | null = null;
    if (entries) for (const entry of entries) owner = entry;
    if (!owner) return { value: DEFAULTS[key], levelOfControl: "controllable_by_this_extension" };
    return {
      value: owner[1],
      levelOfControl: owner[0] === extensionId ? "controlled_by_this_extension" : "controlled_by_other_extensions",
    };
  };

  const snapshot = (key: string): Map<string, SettingState> => {
    const before = new Map<string, SettingState>();
    for (const extension of service.loaded.values()) {
      if (extension.hasApiPermission(permission)) before.set(extension.id, stateFor(extension.id, key));
    }
    return before;
  };

  const notify = (key: string, before: Map<string, SettingState>) => {
    service.broadcast("privacy.onChange", (extension) => {
      if (!extension.hasApiPermission(permission)) return null;
      const previous = before.get(extension.id);
      const next = stateFor(extension.id, key);
      if (previous && previous.value === next.value && previous.levelOfControl === next.levelOfControl) return null;
      return [key, next];
    });
  };

  router.handle(
    "privacy.get",
    (caller, key, raw) => {
      const name = settingKey(key);
      const details = (raw ?? {}) as chrome.types.ChromeSettingGetDetails;
      if (details.incognito) throw new Error(INCOGNITO_ERROR);
      return stateFor(caller.extension.id, name);
    },
    { permission },
  );

  router.handle(
    "privacy.set",
    (caller, key, raw) => {
      const name = settingKey(key);
      const details = (raw ?? {}) as chrome.types.ChromeSettingSetDetails<boolean>;
      checkScope(details.scope);
      if (typeof details.value !== "boolean") throw new Error("Invalid value for privacy setting.");
      const before = snapshot(name);
      let entries = overrides.get(name);
      if (!entries) overrides.set(name, (entries = new Map()));
      entries.delete(caller.extension.id);
      entries.set(caller.extension.id, details.value);
      notify(name, before);
    },
    { permission },
  );

  router.handle(
    "privacy.clear",
    (caller, key, raw) => {
      const name = settingKey(key);
      const details = (raw ?? {}) as chrome.types.ChromeSettingClearDetails;
      checkScope(details.scope);
      const entries = overrides.get(name);
      if (!entries?.has(caller.extension.id)) return;
      const before = snapshot(name);
      entries.delete(caller.extension.id);
      if (entries.size === 0) overrides.delete(name);
      notify(name, before);
    },
    { permission },
  );

  service.onUnload((extensionId) => {
    for (const [key, entries] of [...overrides]) {
      if (!entries.has(extensionId)) continue;
      const before = snapshot(key);
      entries.delete(extensionId);
      if (entries.size === 0) overrides.delete(key);
      notify(key, before);
    }
  });
}
