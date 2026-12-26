import type { EngineKeyEvent } from "../react";

export interface Chord {
  key: string;
  super: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

const MODS: Record<string, keyof Omit<Chord, "key">> = {
  cmd: "super",
  command: "super",
  super: "super",
  meta: "super",
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
};
const KEYS: Record<string, string> = { esc: "escape", return: "enter", " ": "space", spacebar: "space", del: "delete", plus: "+" };
const SHIFTED: Record<string, string> = { "+": "=", _: "-" };
const MODIFIER = /^(left|right)?(shift|ctrl|control|alt|option|super|meta|cmd|command)$/;

function chord(key: string, mods: Omit<Chord, "key">): Chord {
  const named = KEYS[key] ?? key;
  const base = SHIFTED[named];
  return base ? { ...mods, key: base, shift: true } : { ...mods, key: named };
}

export function parseChord(spec: string): Chord | null {
  const text = spec.trim().toLowerCase();
  if (!text) return null;
  const parts = text.split("+").filter(Boolean);
  const key = text === "+" || text.endsWith("++") ? "+" : parts.pop();
  if (!key || MODS[key]) return null;
  const mods = { super: false, ctrl: false, alt: false, shift: false };
  for (const part of parts) {
    const mod = MODS[part];
    if (!mod) return null;
    mods[mod] = true;
  }
  return chord(key, mods);
}

export function formatChord(value: Chord, platform: NodeJS.Platform = process.platform): string {
  const parts: string[] = [];
  if (value.super) parts.push(platform === "darwin" ? "cmd" : "super");
  if (value.ctrl) parts.push("ctrl");
  if (value.alt) parts.push("alt");
  if (value.shift) parts.push("shift");
  parts.push(value.key);
  return parts.join("+");
}

export function chordFromEvent(event: EngineKeyEvent): Chord | null {
  const key = event.key.toLowerCase();
  if (!key || key === "unknown" || MODIFIER.test(key)) return null;
  const { super: cmd, ctrl, alt, shift } = event.mods;
  return chord(key, { super: cmd, ctrl, alt, shift });
}

export function sameChord(a: Chord, b: Chord): boolean {
  return a.key === b.key && a.super === b.super && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;
}
