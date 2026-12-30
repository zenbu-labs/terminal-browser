import { formatChord, parseChord, sameChord } from "./chords";
import type { Chord } from "./chords";
import type { Manifest, ManifestCommand } from "./manifest";
import type { StoredExtension } from "./records";
import type { ExtensionCommand } from "./types";

export const EXECUTE_ACTION = ["_execute_action", "_execute_browser_action", "_execute_page_action"];
const MAX_SUGGESTED_KEYS = 4;

const CHROME_KEYS: Record<string, string> = {
  comma: ",",
  period: ".",
  home: "home",
  end: "end",
  pageup: "pageup",
  pagedown: "pagedown",
  space: "space",
  insert: "insert",
  delete: "delete",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
  medianexttrack: "medianexttrack",
  mediaplaypause: "mediaplaypause",
  mediaprevtrack: "mediaprevtrack",
  mediastop: "mediastop",
};

function platformKey(platform: NodeJS.Platform): string {
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "windows";
  return "linux";
}

export function parseChromeShortcut(spec: string, platform: NodeJS.Platform = process.platform): Chord | null {
  const parts = spec.split("+").map((part) => part.trim().toLowerCase());
  const key = parts.pop();
  if (!key) return null;
  const chord: Chord = { key: "", super: false, ctrl: false, alt: false, shift: false };
  const mac = platform === "darwin";
  for (const part of parts) {
    if (part === "ctrl") chord[mac ? "super" : "ctrl"] = true;
    else if (part === "command" && mac) chord.super = true;
    else if (part === "macctrl" && mac) chord.ctrl = true;
    else if (part === "alt") chord.alt = true;
    else if (part === "shift") chord.shift = true;
    else return null;
  }
  if (!chord.ctrl && !chord.alt && !chord.super && !key.startsWith("media")) return null;
  if (chord.ctrl && chord.alt && !mac) return null;
  if (/^[a-z0-9]$/.test(key)) chord.key = key;
  else if (CHROME_KEYS[key]) chord.key = CHROME_KEYS[key];
  else return null;
  return chord;
}

function suggestedKey(command: ManifestCommand, platform: NodeJS.Platform): string | null {
  const suggested = command.suggested_key;
  if (!suggested) return null;
  if (typeof suggested === "string") return suggested;
  return suggested[platformKey(platform)] ?? suggested.default ?? null;
}

export function commandsFor(manifest: Manifest, record: Pick<StoredExtension, "shortcuts">, platform: NodeJS.Platform = process.platform): ExtensionCommand[] {
  let suggestions = 0;
  return Object.entries(manifest.commands ?? {}).map(([name, command]) => {
    const override = record.shortcuts[name];
    let shortcut = "";
    if (override !== undefined) {
      const chord = parseChromeShortcut(override, platform);
      shortcut = chord ? formatChord(chord, platform) : "";
    } else {
      const raw = suggestedKey(command, platform);
      const chord = raw ? parseChromeShortcut(raw, platform) : null;
      if (chord && suggestions++ < MAX_SUGGESTED_KEYS) shortcut = formatChord(chord, platform);
    }
    return { name, description: command.description ?? "", shortcut };
  });
}

export function formatShortcut(shortcut: string, platform: NodeJS.Platform = process.platform): string {
  const chord = parseChord(shortcut);
  return chord ? formatChord(chord, platform) : "";
}

const MAC_SYMBOLS: [keyof Omit<Chord, "key">, string][] = [
  ["ctrl", "⌃"],
  ["alt", "⌥"],
  ["shift", "⇧"],
  ["super", "⌘"],
];

const KEY_TEXT: Record<string, string> = {
  ",": "Comma",
  ".": "Period",
  space: "Space",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  insert: "Insert",
  delete: "Delete",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
};

export function chromeShortcutText(chord: Chord, platform: NodeJS.Platform = process.platform): string {
  const key = KEY_TEXT[chord.key] ?? chord.key.toUpperCase();
  if (platform === "darwin") {
    const symbols = MAC_SYMBOLS.filter(([mod]) => chord[mod]).map(([, symbol]) => symbol).join("");
    return `${symbols}${chord.key === "," ? "," : chord.key === "." ? "." : key}`;
  }
  const parts: string[] = [];
  if (chord.ctrl) parts.push("Ctrl");
  if (chord.alt) parts.push("Alt");
  if (chord.shift) parts.push("Shift");
  if (chord.super) parts.push("Search");
  parts.push(key);
  return parts.join("+");
}

export interface ActiveCommand {
  id: string;
  name: string;
  chord: Chord;
}

export interface CommandOwner {
  id: string;
  manifest: Manifest;
  record: Pick<StoredExtension, "shortcuts">;
}

export function activeCommands(owners: CommandOwner[], reserved: Chord[]): ActiveCommand[] {
  const taken: ActiveCommand[] = [];
  for (const { id, manifest, record } of owners) {
    for (const command of commandsFor(manifest, record)) {
      const chord = command.shortcut ? parseChord(command.shortcut) : null;
      if (!chord) continue;
      const userSet = record.shortcuts[command.name] !== undefined;
      if (!userSet && reserved.some((other) => sameChord(other, chord))) continue;
      if (taken.some((other) => sameChord(other.chord, chord))) continue;
      taken.push({ id, name: command.name, chord });
    }
  }
  return taken;
}

export function listCommands(owner: CommandOwner, active: ActiveCommand[] | null, reserved: Chord[]): ExtensionCommand[] {
  return commandsFor(owner.manifest, owner.record).map((command) => {
    const chord = command.shortcut ? parseChord(command.shortcut) : null;
    if (!chord) return command;
    const live = active
      ? active.some((entry) => entry.id === owner.id && entry.name === command.name)
      : owner.record.shortcuts[command.name] !== undefined || !reserved.some((other) => sameChord(other, chord));
    return live ? command : { ...command, shortcut: "" };
  });
}
