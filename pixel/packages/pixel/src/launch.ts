import { RELAUNCH_FD_ENV } from "./relaunch";
import { RESUME_LAUNCHER_ENV, RESUME_TOKEN_ENV } from "./resume";
import { SCREEN_SOCKET_ENV } from "./screen";

const LAUNCH_KEYS = [
  "PIXEL_TTY",
  "PIXEL_EMBED",
  RELAUNCH_FD_ENV,
  SCREEN_SOCKET_ENV,
  RESUME_TOKEN_ENV,
  RESUME_LAUNCHER_ENV,
] as const;

const taken: Partial<Record<(typeof LAUNCH_KEYS)[number], string>> = {};

export function takeLaunchEnv(keys: readonly (typeof LAUNCH_KEYS)[number][] = LAUNCH_KEYS): typeof taken {
  for (const key of keys) {
    const value = process.env[key];
    if (value === undefined) continue;
    taken[key] = value;
    delete process.env[key];
  }
  return taken;
}
