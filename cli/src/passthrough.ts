import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PASSTHROUGH_CONFIG_LINE } from "@zenbu-labs/pixel/terminal";
import type { Terminal } from "@zenbu-labs/pixel/terminal";

const DEFAULT_CONFIG_PATH = path.join(os.homedir(), ".tmux.conf");

function shownPath(file: string): string {
  const home = os.homedir();
  return file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
}

function configPathOf(terminal: Terminal): string {
  return terminal.passthroughConfigPath?.() ?? DEFAULT_CONFIG_PATH;
}

export function passthroughHint(terminal: Terminal): string {
  // fixme: placeholder copy
  return `graphics inside tmux need passthrough. To enable manually, add this line to ${shownPath(configPathOf(terminal))}\n\n  ${PASSTHROUGH_CONFIG_LINE}\n`;
}

type Choice = "session" | "always" | "cancel";

function addToConfig(file: string): boolean {
  try {
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (current.split("\n").some((line) => line.trim() === PASSTHROUGH_CONFIG_LINE)) return true;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const separator = current && !current.endsWith("\n") ? "\n" : "";
    fs.appendFileSync(file, `${separator}${PASSTHROUGH_CONFIG_LINE}\n`);
    return true;
  } catch {
    return false;
  }
}

function enable(terminal: Terminal, choice: Choice, configPath: string): boolean {
  if (choice === "cancel") return false;
  if (choice === "always" && !addToConfig(configPath)) return false;
  return terminal.allowPassthrough?.() ?? false;
}

function options(shownConfigPath: string): { choice: Choice; label: string }[] {
  return [
    // fixme: placeholder copy
    { choice: "session", label: "enable for session" },
    // fixme: placeholder copy
    { choice: "always", label: `enable permanently (updates ${shownConfigPath})` },
    // fixme: placeholder copy
    { choice: "cancel", label: "cancel" },
  ];
}

function render(shownConfigPath: string, selected: number): string {
  const lines = [
    // fixme: placeholder copy
    "To display graphics inside tmux, passthrough needs to be enabled:",
    "",
    ...options(shownConfigPath).map(({ label }, index) =>
      index === selected ? `\x1b[1m❯ ${index + 1}. ${label}\x1b[0m` : `  ${index + 1}. ${label}`,
    ),
    "",
    // fixme: placeholder copy
    `To enable manually, add this line to ${shownConfigPath}`,
    `  ${PASSTHROUGH_CONFIG_LINE}`,
  ];
  return `\x1b[H\x1b[2J\r\n${lines.map((line) => `  ${line}`).join("\r\n")}`;
}

type Key = "up" | "down" | "enter" | "cancel" | 1 | 2 | 3;

const KEYS: [string, Key][] = [
  ["\x1b[13u", "enter"],
  ["\x1b[99;5u", "cancel"],
  ["\x1b[27u", "cancel"],
  ["\x1b[A", "up"],
  ["\x1bOA", "up"],
  ["\x1b[B", "down"],
  ["\x1bOB", "down"],
  ["\x1b", "cancel"],
  ["\r", "enter"],
  ["\n", "enter"],
  ["\x03", "cancel"],
  ["q", "cancel"],
  ["Q", "cancel"],
  ["k", "up"],
  ["j", "down"],
  ["1", 1],
  ["2", 2],
  ["3", 3],
];

function keysIn(input: string): Key[] {
  const keys: Key[] = [];
  let at = 0;
  while (at < input.length) {
    const match = KEYS.find(([sequence]) => input.startsWith(sequence, at));
    if (match) keys.push(match[1]);
    at += match ? match[0].length : 1;
  }
  return keys;
}

export function askToAllowPassthrough(terminal: Terminal): Promise<boolean> {
  const configPath = configPathOf(terminal);
  const shown = shownPath(configPath);
  const choices = options(shown).map(({ choice }) => choice);
  const stdin = process.stdin;
  const wasRaw = stdin.isRaw;
  let selected = 0;
  stdin.setRawMode(true);
  fs.writeSync(1, `\x1b[?1049h\x1b[?25l${render(shown, selected)}`);
  stdin.resume();
  return new Promise((resolve) => {
    const finish = (choice: Choice) => {
      stdin.off("data", onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      fs.writeSync(1, "\x1b[H\x1b[2J\x1b[?25h\x1b[?1049l");
      resolve(enable(terminal, choice, configPath));
    };
    const onData = (chunk: Buffer) => {
      for (const key of keysIn(chunk.toString("utf8"))) {
        if (key === "cancel") return finish("cancel");
        if (key === "enter") return finish(choices[selected]);
        if (typeof key === "number") return finish(choices[key - 1]);
        selected = (selected + (key === "down" ? 1 : choices.length - 1)) % choices.length;
      }
      fs.writeSync(1, render(shown, selected));
    };
    stdin.on("data", onData);
  });
}
