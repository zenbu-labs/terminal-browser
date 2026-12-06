import { RELAUNCH_FD_ENV } from "./relaunch";
import { SCREEN_SOCKET_ENV } from "./screen";

const LAUNCH_KEYS = ["PIXEL_TTY", "PIXEL_EMBED", RELAUNCH_FD_ENV, SCREEN_SOCKET_ENV] as const;

const taken: Partial<Record<(typeof LAUNCH_KEYS)[number], string>> = {};

export function takeLaunchEnv(): typeof taken {
  for (const key of LAUNCH_KEYS) {
    const value = process.env[key];
    if (value === undefined) continue;
    taken[key] = value;
    delete process.env[key];
  }
  return taken;
}
