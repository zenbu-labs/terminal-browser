type CommandKeys =
  | { kind: "shared"; keys: string[] }
  | { kind: "platform"; mac: string[]; other: string[] };

interface CommandDef {
  label: string;
  keys: CommandKeys;
}

const shared = (keys: string[]): CommandKeys => ({ kind: "shared", keys });
const platform = (mac: string[], other: string[]): CommandKeys => ({ kind: "platform", mac, other });

export const COMMANDS = {
  palette: { label: "Command palette", keys: platform(["cmd+p"], ["ctrl+k", "alt+k"]) },
  "settings.open": { label: "Settings", keys: shared(["ctrl+,"]) },
  "tab.new": { label: "New tab", keys: platform(["ctrl+t", "cmd+t"], ["ctrl+t"]) },
  "tab.close": { label: "Close tab", keys: platform(["cmd+w"], ["ctrl+w"]) },
  "tab.duplicate": { label: "Duplicate tab", keys: platform(["ctrl+shift+d", "cmd+shift+d"], ["ctrl+shift+d"]) },
  "tab.copyLink": { label: "Copy tab link", keys: platform(["ctrl+shift+c", "cmd+shift+c"], ["ctrl+alt+c"]) },
  "tab.rename": { label: "Rename tab", keys: platform(["ctrl+alt+r", "cmd+alt+r"], ["ctrl+alt+r"]) },
  "tab.next": {
    label: "Next tab",
    keys: platform(["ctrl+tab", "cmd+alt+right"], ["ctrl+tab", "ctrl+pagedown"]),
  },
  "tab.previous": {
    label: "Previous tab",
    keys: platform(["ctrl+shift+tab", "cmd+alt+left"], ["ctrl+shift+tab", "ctrl+pageup"]),
  },
  "url.edit": { label: "Edit URL", keys: platform(["ctrl+l", "cmd+l"], ["ctrl+l"]) },
  find: { label: "Find in page", keys: platform(["cmd+shift+f"], ["ctrl+shift+f"]) },
  "page.reload": { label: "Reload page", keys: platform(["ctrl+r", "cmd+r"], ["ctrl+r"]) },
  "page.back": { label: "Back", keys: platform(["ctrl+[", "cmd+["], ["ctrl+["]) },
  "page.forward": { label: "Forward", keys: platform(["ctrl+]", "cmd+]"], ["ctrl+]"]) },
  "devtools.toggle": {
    label: "Toggle devtools",
    keys: platform(["cmd+shift+i", "f12"], ["ctrl+shift+i", "f12"]),
  },
  "devtools.console": { label: "Devtools console", keys: platform(["cmd+alt+j"], ["ctrl+alt+j"]) },
  "record.toggle": { label: "Record page", keys: shared(["ctrl+shift+r"]) },
  "grab.toggle": { label: "Send to agent", keys: shared(["ctrl+g"]) },
  "history.open": { label: "Tab history", keys: shared([]) },
  "data.clear": {
    label: "Clear browsing data",
    keys: platform(["ctrl+shift+x", "cmd+shift+x"], ["ctrl+shift+x"]),
  },
  "data.import": {
    label: "Import from browser",
    keys: platform(["ctrl+shift+o", "cmd+shift+o"], ["ctrl+shift+o"]),
  },
  "toolbar.toggle": { label: "Toggle toolbar", keys: shared(["ctrl+s"]) },
  "zoom.in": { label: "Zoom in", keys: platform(["ctrl+=", "cmd+="], ["ctrl+="]) },
  "zoom.out": { label: "Zoom out", keys: platform(["ctrl+-", "cmd+-"], ["ctrl+-"]) },
  "zoom.reset": { label: "Reset zoom", keys: platform(["ctrl+0", "cmd+0"], ["ctrl+0"]) },
  "ui.zoom.in": { label: "Zoom UI in", keys: platform(["ctrl+shift+=", "cmd+shift+="], ["ctrl+shift+="]) },
  "ui.zoom.out": { label: "Zoom UI out", keys: platform(["ctrl+shift+-", "cmd+shift+-"], ["ctrl+shift+-"]) },
  "ui.zoom.reset": {
    label: "Reset UI zoom",
    keys: platform(["ctrl+shift+0", "cmd+shift+0"], ["ctrl+shift+0"]),
  },
  quit: { label: "Quit", keys: platform(["ctrl+q", "ctrl+c"], ["ctrl+q"]) },
} satisfies Record<string, CommandDef>;

export type CommandId = keyof typeof COMMANDS;

export const COMMAND_IDS = Object.keys(COMMANDS) as CommandId[];

export function isCommandId(value: string): value is CommandId {
  return Object.prototype.hasOwnProperty.call(COMMANDS, value);
}

export function commandLabel(id: CommandId): string {
  return COMMANDS[id].label;
}

export function defaultKeys(id: CommandId, os: NodeJS.Platform = process.platform): string[] {
  const keys = COMMANDS[id].keys;
  if (keys.kind === "shared") return keys.keys;
  return os === "darwin" ? keys.mac : keys.other;
}
