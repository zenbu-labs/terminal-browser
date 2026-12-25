import os from "node:os";
import path from "node:path";

import { LOGS_DIR } from "../paths";
import { z } from "zod";

import { AUTO, DISPLAY_FPS, UNCAPPED } from "./render";
import { SEARCH_ENGINES, SUGGESTIONS_OFF } from "./search";
import { PAGE_ZOOM_RANGE, parsePageZoom } from "./zoom";

export type SettingGroup = "general" | "appearance" | "advanced";

export interface SettingChoice {
  value: string;
  name: string;
  logo: string | null;
}

interface SettingDef<S extends z.ZodType> {
  group: SettingGroup;
  label: string;
  hint: string;
  schema: S;
  default: z.infer<S>;
  choices?: SettingChoice[];
  inverted?: boolean;
  unit?: string;
}

function setting<S extends z.ZodType>(def: SettingDef<S>): SettingDef<S> {
  return def;
}

const plain = (value: string, name = value): SettingChoice => ({ value, name, logo: null });

const onOff = [plain("on", "On"), plain("off", "Off")];

export const ENGINE_LOG_FILE = path.join(LOGS_DIR, "engine.jsonl");
const ENGINE_LOG_FILE_SHORT = ENGINE_LOG_FILE.replace(os.homedir() + path.sep, "~" + path.sep);

export const SETTINGS = {
  "search.engine": setting({
    group: "general",
    label: "Search engine",
    hint: "Default search engine used for search queries.",
    schema: z.string(),
    default: SEARCH_ENGINES[0].search,
    choices: SEARCH_ENGINES.map(({ search, name, logo }) => ({ value: search, name, logo })),
  }),
  "search.suggestions": setting({
    group: "general",
    label: "Search suggestions",
    hint: "Provider for autocomplete suggestions.",
    schema: z.string(),
    default: SEARCH_ENGINES[0].suggest!,
    choices: [
      ...SEARCH_ENGINES.filter((engine) => engine.suggest).map(({ suggest, name, logo }) => ({
        value: suggest!,
        name,
        logo,
      })),
      { value: SUGGESTIONS_OFF, name: "Off", logo: null },
    ],
  }),
  "search.recentUrls": setting({
    group: "general",
    label: "Recent sites in results",
    hint: "Show sites you have visited at the top of new tab results.",
    schema: z.enum(["on", "off"]),
    default: "on",
    choices: onOff,
  }),
  "mouse.focusClick": setting({
    group: "general",
    label: "Click on focus",
    hint: "Simulate a click when the browser gains focus after recent mouse movement, for terminals that don't forward the click used to focus the pane.",
    schema: z.enum(["on", "off"]),
    default: "on",
    choices: onOff,
  }),
  "telemetry.usage": setting({
    group: "general",
    label: "Disable anonymous telemetry",
    hint: "Minimal anonymous events are tracked to help improve the project",
    schema: z.enum(["on", "off"]),
    default: "on",
    choices: onOff,
    inverted: true,
  }),
  "telemetry.crashReports": setting({
    group: "general",
    label: "Disable crash reports",
    hint: "Crash reporting helps improve the project and prevents future crashes",
    schema: z.enum(["on", "off"]),
    default: "on",
    choices: onOff,
    inverted: true,
  }),
  "updates.check": setting({
    group: "general",
    label: "Disable update checks",
    hint: "Prevents terminal-browser from making a network request to check if an update is available",
    schema: z.enum(["on", "off"]),
    default: "on",
    choices: onOff,
    inverted: true,
  }),
  "window.transparent": setting({
    group: "general",
    label: "Transparent website backgrounds",
    hint: "The terminal background will show through pages without a background color",
    schema: z.enum(["on", "off"]),
    default: "off",
    choices: onOff,
  }),
  "tabs.scroll": setting({
    group: "appearance",
    label: "Scrollable tabs",
    hint: "When tabs don't fit inside tab bar, scroll the tab bar sideways instead of shrinking tabs down to their icons",
    schema: z.enum(["on", "off"]),
    default: "off",
    choices: onOff,
  }),
  "tabs.fullUrl": setting({
    group: "appearance",
    label: "Show full url when tab is active",
    hint: "When a tab is active the full url of the website will show, instead of its title",
    schema: z.enum(["on", "off"]),
    default: "off",
    choices: onOff,
  }),
  "agent.glow": setting({
    group: "appearance",
    label: "Show glow when agent using browser",
    hint: "When an agent is controlling the browser, show a blue glow around it (automatically hides after 10s of inactivity)",
    schema: z.enum(["on", "off"]),
    default: "on",
    choices: onOff,
  }),
  "window.padding": setting({
    group: "appearance",
    label: "Padding around browser tab",
    hint: "Add padding around browser tab",
    schema: z.enum(["on", "off"]),
    default: "on",
    choices: onOff,
  }),
  "window.border": setting({
    group: "appearance",
    label: "Border around browser tab",
    hint: "Draw a border around the sides of the browser tab",
    schema: z.enum(["on", "off"]),
    default: "on",
    choices: onOff,
  }),
  "window.rounded": setting({
    group: "appearance",
    label: "Rounded Browser tab",
    hint: "Round the corners of the browser tab",
    schema: z.enum(["on", "off"]),
    default: "off",
    choices: onOff,
  }),
  "search.recentUrlsLimit": setting({
    group: "advanced",
    label: "Recent sites max count",
    hint: "The maximum number of websites saved in recent tab history",
    schema: z.coerce.string().regex(/^[1-9]\d*$/, "expected a whole number of sites"),
    default: "5000",
    unit: "sites",
    choices: [plain("1000"), plain("5000"), plain("20000")],
  }),
  "page.zoom": setting({
    group: "general",
    label: "Default page zoom",
    hint: "Zoom for each site you have not zoomed yourself. Sites you zoom keep their own zoom.",
    schema: z.coerce
      .string()
      .refine((value) => parsePageZoom(value) !== null, `expected ${PAGE_ZOOM_RANGE}`)
      .transform((value) => String(parsePageZoom(value))),
    default: "1",
    choices: [
      plain("0.5", "50%"),
      plain("0.67", "67%"),
      plain("0.75", "75%"),
      plain("0.8", "80%"),
      plain("0.9", "90%"),
      plain("1", "100%"),
      plain("1.1", "110%"),
      plain("1.25", "125%"),
      plain("1.5", "150%"),
      plain("1.75", "175%"),
      plain("2", "200%"),
    ],
  }),
  "render.fps": setting({
    group: "advanced",
    label: "Frame rate",
    hint: "How many times the screen is allowed to update per second.",
    schema: z.coerce
      .string()
      .regex(
        /^(display|uncapped|[1-9]\d*(\.\d+)?)$/,
        "expected display, uncapped, or a number of frames per second",
      ),
    default: DISPLAY_FPS,
    unit: "fps",
    choices: [
      plain(DISPLAY_FPS, "Display"),
      plain("30"),
      plain("60"),
      plain(UNCAPPED, "Uncapped"),
    ],
  }),
  "render.presenter": setting({
    group: "advanced",
    label: "Image transmission format",
    hint: "The format pixels are transmitted to the terminal. Applies to new windows.",
    schema: z.enum([AUTO, "full", "patched", "animation"]),
    default: AUTO,
    choices: [
      plain(AUTO, "Automatic"),
      plain("full", "Whole frame"),
      plain("patched", "Patches"),
      plain("animation", "Kitty animation"),
    ],
  }),
  "render.transport": setting({
    group: "advanced",
    label: "Frame transport",
    hint: "The mechanism used to transmit pixels to the terminal. Applies to new windows.",
    schema: z.enum([AUTO, "shared", "file", "inline"]),
    default: AUTO,
    choices: [
      plain(AUTO, "Automatic"),
      plain("shared", "Shared memory"),
      plain("file", "File"),
      plain("inline", "Inline"),
    ],
  }),
  "render.tiles": setting({
    group: "advanced",
    label: "Tiled image transmission",
    hint: "Send image updates as non overlapping tiles, instead of overlaid patches",
    schema: z.enum([AUTO, "on", "off"]),
    default: AUTO,
    choices: [plain(AUTO, "Automatic"), plain("on", "Yes"), plain("off", "No")],
  }),
  "render.imageRate": setting({
    group: "advanced",
    label: "Max image transfer speed (MB/s)",
    hint: "How much image data per second is sent to the terminal",
    schema: z.coerce
      .string()
      .refine(
        (value) => value === AUTO || (Number.isFinite(Number(value)) && Number(value) > 0),
        "auto or number of megabytes per second",
      ),
    default: AUTO,
    unit: "MB/s",
    choices: [plain(AUTO, "Automatic")],
  }),
  "render.frameEvents": setting({
    group: "advanced",
    label: "Display debug actions",
    hint: "Overlay internal debugging information at the top of the browser.",
    schema: z.enum(["on", "off"]),
    default: "off",
    choices: onOff,
  }),
  "render.transmitOutlines": setting({
    group: "advanced",
    label: "Highlight updates",
    hint: "Display a border around new images sent to the terminal.",
    schema: z.enum(["on", "off"]),
    default: "off",
    choices: onOff,
  }),
  "debug.logFile": setting({
    group: "advanced",
    label: "Enable logging",
    hint: `Write internal logs to ${ENGINE_LOG_FILE_SHORT}`,
    schema: z.enum(["on", "off"]),
    default: "off",
    choices: onOff,
  }),
  "debug.developerMode": setting({
    group: "advanced",
    label: "Developer mode",
    hint: "Show developer commands in the command palette",
    schema: z.enum(["on", "off"]),
    default: "off",
    choices: onOff,
  }),
};

export type SettingKey = keyof typeof SETTINGS;

export type Settings = { [K in SettingKey]: z.infer<(typeof SETTINGS)[K]["schema"]> };

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

export function isSettingKey(value: string): value is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTINGS, value);
}

export function defaultSettings(): Settings {
  const out = {} as Record<string, unknown>;
  for (const key of SETTING_KEYS) out[key] = SETTINGS[key].default;
  return out as Settings;
}
