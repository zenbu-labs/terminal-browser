import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor, waitForColorGone } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { CLI, PAGES, sandbox, until } from "./harness.mjs";

// fixme: placeholder copy
const PASSTHROUGH_PROMPT = "To display graphics inside tmux, passthrough needs to be enabled:";
// fixme: placeholder copy
const PASSTHROUGH_HINT = "terminal-browser: graphics inside tmux need passthrough.";
const PASSTHROUGH_CONFIG_LINE = "set -g allow-passthrough on";
// fixme: placeholder copy
const ENABLE_PERMANENTLY = "2. enable permanently (updates ~/.tmux.conf)";
const SHELL_PROMPT = "pages $";
const OPEN = "terminal-browser open tmux.html";
const PAGE = { x: 0.5, y: 0.25 };
const SPLIT_PAGE = { x: 0.75, y: 0.25 };
const BUTTON = { col: 50, row: 24 };
const MAGENTA = "#ff00ff";
const CYAN = "#00ffff";
const GREEN = "#00ff00";
const RESTORED = "0 0 0 0 0 1";
const PANE_MODES = "#{alternate_on} #{mouse_any_flag} #{mouse_button_flag} #{mouse_all_flag} #{mouse_sgr_flag} #{cursor_flag}";

function installed(program) {
  try {
    execFileSync("sh", ["-c", `command -v ${program}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function tmuxShell(box, extraEnv = {}) {
  const socket = `tb-e2e-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const bin = path.join(box.dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "terminal-browser"), `#!/bin/sh\nexec node '${CLI}' "$@"\n`, { mode: 0o755 });
  const tmux = (...args) => execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" }).trim();
  const shell = {
    command: ["tmux", "-L", socket, "-f", "/dev/null", "new-session", "bash", "--noprofile", "--norc"],
    env: { PATH: `${bin}:${process.env.PATH}`, PS1: `${SHELL_PROMPT} `, BASH_SILENCE_DEPRECATION_WARNING: "1", ...extraEnv },
    passthrough: () => tmux("show-options", "-Apv", "allow-passthrough"),
    config: () => {
      try {
        return fs.readFileSync(path.join(tmux("show-environment", "-g", "HOME").slice("HOME=".length), ".tmux.conf"), "utf8");
      } catch {
        return null;
      }
    },
    printed: () => tmux("capture-pane", "-p", "-S", "-"),
    panes: () => tmux("list-panes", "-F", "#{pane_id}").split("\n"),
    focusLastPane: () => tmux("select-pane", "-t", "{right}"),
    async idle() {
      // fixme: placeholder copy
      await until(() => tmux("display-message", "-p", "#{pane_current_command}") === "bash", "the shell back in the tmux pane", 15000);
      return tmux("display-message", "-p", PANE_MODES);
    },
    stop() {
      try {
        tmux("kill-server");
      } catch {}
    },
  };
  return shell;
}

async function openInTmux(term) {
  await expect(term).toHaveText(SHELL_PROMPT);
  await term.type(OPEN);
  await term.press("Enter");
}

const tmuxTest = installed("tmux") ? test : test.skip;

tmuxTest("a first-time tmux user opens a page by its file name: the passthrough prompt, the page, typing, a click, quitting, and a second open that skips the prompt", async ({ launch }) => {
  const box = sandbox();
  const shell = tmuxShell(box);
  const term = box.run(launch, shell.command, { cwd: PAGES, env: shell.env, timeout: 60000 });
  try {
    await openInTmux(term);
    await expect(term).toHaveText(PASSTHROUGH_PROMPT);
    await expect(term).toHaveText(PASSTHROUGH_CONFIG_LINE);
    expect(shell.passthrough()).toBe("off");
    await term.press("Enter");
    await waitForColor(term, PAGE, MAGENTA, 60000);
    expect(shell.passthrough()).toBe("on");

    await term.type("hi");
    await waitForColor(term, PAGE, CYAN);
    await term.click(BUTTON);
    await waitForColor(term, PAGE, GREEN);

    await term.press("ctrl+q");
    expect(await shell.idle()).toBe(RESTORED);
    await waitForColorGone(term, PAGE, GREEN);

    await term.type(OPEN);
    await term.press("Enter");
    await waitForColor(term, PAGE, MAGENTA, 30000);
    await term.press("ctrl+q");
    expect(await shell.idle()).toBe(RESTORED);
    await waitForColorGone(term, PAGE, MAGENTA);
  } finally {
    shell.stop();
    await box.cleanup();
  }
});

tmuxTest("bare terminal-browser in a tmux started from a terminal with its own pane socket still asks for passthrough; 3 cancels, printing the config line and leaving passthrough off", async ({ launch }) => {
  const box = sandbox();
  const shell = tmuxShell(box, { TERMINAL_BROWSER_TERMINAL_SOCKET: path.join(box.dir, "outer-terminal.sock") });
  const term = box.run(launch, shell.command, { cwd: PAGES, env: shell.env });
  try {
    await expect(term).toHaveText(SHELL_PROMPT);
    await term.type("terminal-browser");
    await term.press("Enter");
    await expect(term).toHaveText(PASSTHROUGH_PROMPT);
    await term.press("3");
    expect(await shell.idle()).toBe(RESTORED);
    await term.type("echo exited:$?");
    await term.press("Enter");
    await expect(term).toHaveText("exited:1");
    const printed = shell.printed();
    expect(printed.includes(PASSTHROUGH_HINT)).toBe(true);
    expect(printed.includes(PASSTHROUGH_CONFIG_LINE)).toBe(true);
    expect(shell.passthrough()).toBe("off");
  } finally {
    shell.stop();
    await box.cleanup();
  }
});

tmuxTest("choosing enable permanently with the arrow keys adds the passthrough line to the tmux config and opens the page", async ({ launch }) => {
  const box = sandbox();
  const shell = tmuxShell(box);
  const term = box.run(launch, shell.command, { cwd: PAGES, env: shell.env, timeout: 60000 });
  try {
    await openInTmux(term);
    await expect(term).toHaveText(ENABLE_PERMANENTLY);
    expect(shell.config()).toBe(null);
    await term.press("Down");
    await term.press("Down");
    await term.press("Up");
    await term.press("Enter");
    await waitForColor(term, PAGE, MAGENTA, 60000);
    expect(shell.passthrough()).toBe("on");
    expect(shell.config()).toBe(`${PASSTHROUGH_CONFIG_LINE}\n`);
    await term.press("ctrl+q");
    expect(await shell.idle()).toBe(RESTORED);
  } finally {
    shell.stop();
    await box.cleanup();
  }
});

tmuxTest("open --split inside tmux with passthrough off asks in the calling pane first, then the page opens in the new pane", async ({ launch }) => {
  const box = sandbox();
  const shell = tmuxShell(box);
  const term = box.run(launch, shell.command, { cwd: PAGES, env: shell.env, timeout: 60000 });
  try {
    await expect(term).toHaveText(SHELL_PROMPT);
    await term.type("terminal-browser open --split right tmux.html");
    await term.press("Enter");
    await expect(term).toHaveText(PASSTHROUGH_PROMPT);
    expect(shell.panes().length).toBe(1);
    await term.press("1");
    await waitForColor(term, SPLIT_PAGE, MAGENTA, 60000);
    expect(shell.panes().length).toBe(2);
    expect(shell.passthrough()).toBe("on");
  } finally {
    shell.stop();
    await box.cleanup();
  }
});

tmuxTest("open --split says that a browser is open without the sandbox, and opens no pane", async ({ launch }) => {
  const box = sandbox();
  const shell = tmuxShell(box);
  const term = box.run(launch, shell.command, { cwd: PAGES, env: shell.env, timeout: 60000 });
  try {
    await expect(term).toHaveText(SHELL_PROMPT);
    await term.type("terminal-browser --headless --no-sandbox tmux.html");
    await term.press("Enter");
    await expect(term).toHaveText("browser id:");
    await term.type("clear; terminal-browser open --split right tmux.html");
    await term.press("Enter");
    await expect(term).toHaveText(PASSTHROUGH_PROMPT);
    await term.press("1");
    await expect(term).toHaveText("another browser is open without the sandbox", { timeout: 10000 });
    expect(shell.panes().length).toBe(1);
  } finally {
    shell.stop();
    await box.cleanup();
  }
});

tmuxTest("opening a page with no terminal on stdin and stdout, as agents do, inside tmux with passthrough off prints the config line, exits 1 and opens no pane", async ({ launch }) => {
  const box = sandbox();
  const shell = tmuxShell(box);
  const output = path.join(box.dir, "opened.txt");
  const term = box.run(launch, shell.command, { cwd: PAGES, env: shell.env });
  try {
    await expect(term).toHaveText(SHELL_PROMPT);
    await term.type(`${OPEN} </dev/null >${output} 2>&1; echo exited:$?`);
    await term.press("Enter");
    await expect(term).toHaveText("exited:1", { timeout: 30000 });
    const printed = fs.readFileSync(output, "utf8");
    expect(printed.includes(PASSTHROUGH_HINT)).toBe(true);
    expect(printed.includes(PASSTHROUGH_CONFIG_LINE)).toBe(true);
    expect(shell.panes().length).toBe(1);
    expect(shell.passthrough()).toBe("off");
  } finally {
    shell.stop();
    await box.cleanup();
  }
});

tmuxTest("a headless browser opened in tmux is shown in a split without naming it, and quitting the split leaves it running", async ({ launch }) => {
  const box = sandbox();
  const shell = tmuxShell(box);
  const term = box.run(launch, shell.command, { cwd: PAGES, env: shell.env, timeout: 60000 });
  try {
    await expect(term).toHaveText(SHELL_PROMPT);
    await term.type("terminal-browser --headless tmux.html");
    await term.press("Enter");
    await expect(term).toHaveText(/browser id: \S+/, { timeout: 60000 });
    expect(shell.panes().length).toBe(1);

    await term.type("clear; terminal-browser attach --split right");
    await term.press("Enter");
    await expect(term).toHaveText(PASSTHROUGH_PROMPT);
    await term.press("1");
    await waitForColor(term, SPLIT_PAGE, MAGENTA, 60000);
    expect(shell.panes().length).toBe(2);
    shell.focusLastPane();
    await term.type("hi");
    await waitForColor(term, SPLIT_PAGE, CYAN);

    await term.press("ctrl+q");
    await until(() => shell.panes().length === 1, "the split to close");
    const [browser] = await box.browsers();
    expect([browser.headless, browser.attached, browser.tabs.length]).toEqual([true, false, 1]);
  } finally {
    shell.stop();
    await box.cleanup();
  }
});
