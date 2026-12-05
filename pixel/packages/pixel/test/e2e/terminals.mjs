import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect } from "testingterm";
import { waitForColors } from "./png.mjs";
import { Screen, screenSocketPath } from "./screen.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "app");
const TMUX_CONF = path.resolve(import.meta.dirname, "tmux.conf");

const MAGENTA = "#ff00ff";
const CYAN = "#00ffff";
const YELLOW = "#ffff00";
const BACKGROUND = "#102030";
const THEME = {
  base: "dark",
  background: BACKGROUND,
  palette: { 0: "#000000", 11: YELLOW, 13: MAGENTA, 14: CYAN },
};

const HOST_TERMINAL = [
  "TERM_PROGRAM_VERSION",
  "COLORTERM",
  "NO_COLOR",
  "GHOSTTY_RESOURCES_DIR",
  "GHOSTTY_BIN_DIR",
  "GHOSTTY_SURFACE_ID",
  "TMUX",
  "TMUX_PANE",
  "KITTY_WINDOW_ID",
  "KITTY_PID",
  "KITTY_LISTEN_ON",
  "WEZTERM_PANE",
  "ITERM_SESSION_ID",
  "VSCODE_INJECTION",
  "CMUX_SURFACE_ID",
  "SUPACODE_SURFACE_ID",
  "THURM_PANE_ID",
  "REX_BLOCK",
  "HERDR_PANE_ID",
  "TTY7_PANE",
  "SSH_CONNECTION",
  "SSH_TTY",
  "SSH_CLIENT",
  "PIXEL_TTY",
  "PIXEL_EMBED",
  "PIXEL_RENDERER",
  "PIXEL_COLORS",
  "TERMINAL_BROWSER_FRAMES",
  "TERMINAL_BROWSER_PRESENT",
];

const NO_TTY = "pixel: tty required";
// fixme: placeholder copy
const DUMB_TERMINAL = "pixel: this terminal can't draw full screen apps (TERM=dumb)";
// fixme: placeholder copy
const PASSTHROUGH_PROMPT = "Graphics inside tmux need passthrough, which is off for this pane.";
const PASSTHROUGH_HINT_START = "graphics inside tmux need passthrough.";
const PASSTHROUGH_CONFIG_LINE = "set -g allow-passthrough on";

export const ENVIRONMENTS = [
  { group: "graphics", name: "full featured terminal", components: "graphics" },
  { group: "graphics", name: "frames sent inline", env: { TERMINAL_BROWSER_FRAMES: "inline" } },
  { group: "graphics", name: "frames sent through a file", env: { TERMINAL_BROWSER_FRAMES: "file" } },
  { group: "graphics", name: "frames sent through shared memory", env: { TERMINAL_BROWSER_FRAMES: "shm" } },
  { group: "graphics", name: "16 colors still shows images in full color", capabilities: { colors: 16 }, components: "graphics" },
  { group: "identity", name: "ghostty 1.3 patches frames in place", env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.3.0" } },
  { group: "identity", name: "ghostty 1.1 redraws whole frames", env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.1.0" } },
  { group: "identity", name: "apple terminal with 256 colors", capabilities: "apple-terminal", env: { TERM_PROGRAM: "Apple_Terminal" }, renderer: "cells", kittyKeyboard: false },
  { group: "identity", name: "tmux-like terminal without passthrough", capabilities: "tmux", renderer: "cells", kittyKeyboard: false },
  { group: "tmux", name: "inside tmux with passthrough on", tmux: ["allow-passthrough on"], kittyKeyboard: false, components: "tmux" },
  { group: "tmux", name: "inside tmux with its default config, so a status bar and no window titles", tmux: ["allow-passthrough on"], defaultConfig: true, kittyKeyboard: false },
  { group: "tmux", name: "inside tmux, frames sent inline", tmux: ["allow-passthrough on"], env: { TERMINAL_BROWSER_FRAMES: "inline" }, kittyKeyboard: false },
  { group: "tmux", name: "inside tmux, frames sent through a file", tmux: ["allow-passthrough on"], env: { TERMINAL_BROWSER_FRAMES: "file" }, kittyKeyboard: false },
  { group: "tmux", name: "inside tmux, enter at the passthrough prompt turns it on", tmux: [], prompt: "enter", kittyKeyboard: false },
  { group: "tmux", name: "inside tmux, quitting at the passthrough prompt", tmux: ["remain-on-exit on"], prompt: "q" },
  { group: "tmux", name: "tmux inside tmux", tmux: ["allow-passthrough on"], nested: true, renderer: "cells", kittyKeyboard: false },
  { group: "tmux", name: "inside tmux with PIXEL_RENDERER=cells and passthrough off", tmux: [], env: { PIXEL_RENDERER: "cells" }, renderer: "cells", kittyKeyboard: false },
  { group: "cells", name: "no kitty graphics", capabilities: { kittyGraphics: false }, renderer: "cells", components: "cells" },
  { group: "cells", name: "xterm preset", capabilities: "xterm", renderer: "cells", kittyKeyboard: false },
  { group: "cells", name: "basic xterm with 16 colors", capabilities: "basic", renderer: "cells", kittyKeyboard: false },
  { group: "cells", name: "PIXEL_RENDERER=cells in a graphics terminal", env: { PIXEL_RENDERER: "cells" }, renderer: "cells" },
  { group: "cells", name: "no kitty graphics or alternate screen", capabilities: { kittyGraphics: false, alternateScreen: false }, renderer: "cells" },
  { group: "input", name: "no kitty keyboard protocol", capabilities: { kittyKeyboard: false }, kittyKeyboard: false, components: "input" },
  { group: "input", name: "no mouse reporting", capabilities: { mouse: false }, mouse: false, components: "input" },
  { group: "input", name: "no mouse reporting or kitty graphics", capabilities: { mouse: false, kittyGraphics: false }, renderer: "cells", mouse: false },
  { group: "input", name: "no alternate screen", capabilities: { alternateScreen: false } },
  { group: "input", name: "no synchronized output, focus events or bracketed paste", capabilities: { synchronizedOutput: false, focusEvents: false, bracketedPaste: false } },
  { group: "refuses", name: "dumb terminal", capabilities: "dumb", refuses: DUMB_TERMINAL },
  { group: "refuses", name: "stdin is not a tty", stdin: "/dev/null", refuses: NO_TTY },
  { group: "refuses", name: "stdout is not a tty", stdout: "/dev/null", refuses: NO_TTY },
];

export function installed(program) {
  try {
    execFileSync("sh", ["-c", `command -v ${program}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function inTmux(socket, options, program, config = TMUX_CONF) {
  const settings = options.flatMap((option) => [";", "set", "-g", ...option.split(" ")]);
  return ["tmux", "-L", socket, "-f", config, "start-server", ...settings, ";", "new-session", ...program];
}

function shellWords(words) {
  return words.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
}

function command(row, socket, app) {
  if (row.nested) {
    const inner = shellWords(["env", "-u", "TMUX", ...inTmux(`${socket}-inner`, row.tmux, ["node", PIXEL, app])]);
    return inTmux(socket, ["allow-passthrough on"], [inner]);
  }
  if (row.tmux && row.prompt === "q") return inTmux(socket, row.tmux, [`${shellWords(["node", PIXEL, app])}; echo ${EXIT_LINE} $?`]);
  if (row.tmux) return inTmux(socket, row.tmux, ["node", PIXEL, app], row.defaultConfig ? "/dev/null" : TMUX_CONF);
  if (row.stdin || row.stdout) {
    const redirects = [row.stdin && `< ${row.stdin}`, row.stdout && `> ${row.stdout}`].filter(Boolean).join(" ");
    return ["sh", "-c", `exec node "$0" "$1" ${redirects}`, PIXEL, app];
  }
  return ["node", PIXEL, app];
}

export function start(launch, row, { app = APP, env: extra } = {}) {
  const socket = `pixel-e2e-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const env = Object.fromEntries(HOST_TERMINAL.map((name) => [name, undefined]));
  const screenSocket = row.defaultConfig ? screenSocketPath() : null;
  if (screenSocket) env.PIXEL_SCREEN_SOCKET = screenSocket;
  const term = launch(command(row, socket, app), {
    cols: 100,
    rows: 30,
    scale: 1,
    isolate: true,
    timeout: 15000,
    theme: THEME,
    capabilities: row.capabilities,
    env: { ...env, ...row.env, ...extra },
  });
  const tmux = (...args) => execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" }).trim();
  return { term, tmux, screen: screenSocket ? new Screen(screenSocket) : null };
}

function passthroughSetting(tmux) {
  const pane = tmux("list-panes", "-a", "-F", "#{pane_id}");
  return tmux("show-options", "-Apv", "-t", pane, "allow-passthrough");
}

const EXIT_LINE = "pixel exited with";

async function paneExitStatus(tmux, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const status = tmux("capture-pane", "-p", "-S", "-").match(new RegExp(`${EXIT_LINE} (\\d+)`))?.[1];
    if (status !== undefined) return status;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // fixme: placeholder copy
  throw new Error(`the tmux pane was still running after ${timeout}ms`);
}

async function answerPassthroughPrompt(term, tmux, row) {
  await expect(term).toHaveText(PASSTHROUGH_PROMPT);
  await expect(term).toHaveText(PASSTHROUGH_CONFIG_LINE);
  await term.screenshot({ name: "passthrough-prompt" });
  expect(passthroughSetting(tmux)).toBe("off");
  await term.press(row.prompt === "enter" ? "Enter" : row.prompt);
  if (row.prompt === "enter") {
    await expect(term).not.toHaveText(PASSTHROUGH_PROMPT);
    expect(passthroughSetting(tmux)).toBe("on");
    return true;
  }
  expect(await paneExitStatus(tmux)).toBe("1");
  const printed = tmux("capture-pane", "-p", "-S", "-");
  expect(printed.includes(`pixel: ${PASSTHROUGH_HINT_START}`)).toBe(true);
  expect(printed.includes(PASSTHROUGH_CONFIG_LINE)).toBe(true);
  expect(passthroughSetting(tmux)).toBe("off");
  tmux("kill-server");
  return false;
}

async function expectRefusal(term, row) {
  await expect(term).toHaveExited({ code: 1 });
  await expect(term).toHaveText(row.refuses, { scrollback: true });
  const screen = await term.screen();
  expect(screen.altScreen).toBe(false);
  expect(screen.mouseTracking).toBe(false);
}

async function expectDrawnAs(term, row, text) {
  if (row.renderer === "cells") {
    await expect(term).toHaveText(text);
    return;
  }
  const screen = await term.screen();
  expect(screen.text.includes("drawn")).toBe(false);
}

function titleReports(term) {
  return {
    started: () => expect(term).toHaveTitle(new RegExp(`size:\\d+x\\d+ clicks:0 bg:${BACKGROUND}`)),
    noKeyYet: async () => expect((await term.screen()).title.includes("key:")).toBe(false),
    key: (name) => expect(term).toHaveTitle(new RegExp(`key:${name}$`)),
    clicks: (count) => expect(term).toHaveTitle(new RegExp(`clicks:${count}`)),
    size: async () => (await term.screen()).title,
    resizedFrom: (before) => expect(term).not.toHaveTitle(before),
  };
}

function drawnReports(screen) {
  const label = /^drawn clicks:/;
  return {
    started: () => screen.waitForText("drawn clicks:0 key:none", 60000),
    noKeyYet: () => screen.waitForText("key:none"),
    key: (name) => screen.waitForText(new RegExp(`key:${name}$`)),
    clicks: (count) => screen.waitForText(`clicks:${count} `),
    size: async () => (await screen.node(label)).y,
    // fixme: placeholder copy
    resizedFrom: (before) => screen.until((drawn) => drawn.nodes.find((node) => label.test(node.text) && node.y !== before), "the label moved by the resize"),
  };
}

async function expectApp(term, row, drawn) {
  const reports = drawn ? drawnReports(drawn) : titleReports(term);
  const backgrounds = [MAGENTA, CYAN];
  let presses = 0;
  const expectColors = (button, background) =>
    waitForColors(term, [
      [{ x: 0.25, y: 0.25 }, button],
      [{ x: 0.75, y: 0.75 }, background],
    ]);
  const press = async (key, name) => {
    await term.press(key);
    presses++;
    await reports.key(name);
    await expectColors(YELLOW, backgrounds[presses % 2]);
  };

  await reports.started();
  await expectColors(YELLOW, MAGENTA);
  await expectDrawnAs(term, row, "drawn clicks:0 key:none");
  await reports.noKeyYet();
  expect((await term.screen()).kittyKeyboard > 0).toBe(row.kittyKeyboard !== false);

  await press("a", "a");
  await press("Up", "up");
  await press("Escape", "escape");
  await expectDrawnAs(term, row, "key:escape");

  await term.click({ col: 10, row: 5 });
  if (row.mouse === false) {
    await press("b", "b");
    await reports.clicks(0);
  } else {
    await reports.clicks(1);
    await term.click({ col: 90, row: 25 });
    await press("c", "c");
    await reports.clicks(1);
  }

  const before = await reports.size();
  await term.resize(60, 20);
  await reports.resizedFrom(before);
  await expectColors(YELLOW, backgrounds[presses % 2]);
  await expectDrawnAs(term, row, "drawn clicks:");

  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
  const screen = await term.screen();
  expect(screen.altScreen).toBe(false);
  expect(screen.mouseTracking).toBe(false);
  expect(screen.kittyKeyboard).toBe(0);
  expect(screen.cursor?.visible).toBe(true);
  await expectColors(BACKGROUND, BACKGROUND);
}

export function environments(group) {
  return ENVIRONMENTS.filter((row) => row.group === group).map((row) => {
    const what = row.refuses
      ? "refuses to start"
      : row.prompt === "q"
        ? "prints the tmux config line and leaves tmux unchanged"
        : `draws with ${row.renderer ?? "kitty graphics"}, takes input, resizes and quits cleanly`;
    // fixme: placeholder copy
    const skip = row.skip ?? (row.tmux && !installed("tmux") ? "tmux is not installed" : null);
    return {
      title: skip ? `${row.name} (skipped: ${skip})` : `${row.name}: ${what}`,
      skip: Boolean(skip),
      async check(launch) {
        const { term, tmux, screen } = start(launch, row);
        try {
          if (row.refuses) return await expectRefusal(term, row);
          if (row.prompt && !(await answerPassthroughPrompt(term, tmux, row))) return;
          await expectApp(term, row, screen);
        } finally {
          screen?.close();
        }
      },
    };
  });
}
