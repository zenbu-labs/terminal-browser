import { spawnSync } from "node:child_process";

function query(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 250, env: { ...process.env, LC_ALL: "C" } });
  return result.status === 0 ? result.stdout : "";
}

export function x11Hz(output: string) {
  const displays = output.split(/^(?=\S+ connected\b)/m);
  const primary = displays.find(display => /^\S+ connected primary\b/.test(display));
  const current = /\s(\d+(?:\.\d+)?)\*/;
  return Number((primary?.match(current) ?? output.match(current))?.[1]) || undefined;
}

export function waylandHz(output: string) {
  return Number(output.match(/refresh:\s*(\d+(?:\.\d+)?)\s*Hz,?\s*flags:[^\n]*\bcurrent\b/)?.[1]) || undefined;
}

let cached: number | undefined;

export function linuxDisplayHz() {
  if (cached !== undefined) return cached;
  const wayland = process.env.WAYLAND_DISPLAY && waylandHz(query("wayland-info", []));
  const hz = wayland || (process.env.DISPLAY && x11Hz(query("xrandr", ["--current"])));
  const hasDisplay = process.env.WAYLAND_DISPLAY || process.env.DISPLAY;
  cached = hz || (hasDisplay ? 60 : 0);
  return cached;
}
