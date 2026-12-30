import type { SettingsSection } from "../types";

export const copy = {
  sections: {
    general: "General",
    appearance: "Browser UI",
    shortcuts: "Shortcuts",
    advanced: "Advanced",
  } satisfies Record<SettingsSection, string>,
  noMatches: "No matching shortcuts",
  recordPrompt: "Press desired key combination and then press ENTER.",
  unbound: "—",
  conflict: (labels: string[]) => `Also ${labels.join(", ")}`,
  reload: "Reload config",
  agent: "Configure with agent",
  version: "Version",
  update: (version: string, command: string) => `${version} is available. Run ${command}`,
  // fixme: placeholder copy
  updateReady: (version: string) => `${version} is installed. Reload to use it, and your tabs will reopen`,
  // fixme: placeholder copy
  updateReload: "Reload",
  configFiles: "Config files",
};
