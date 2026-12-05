import fs from "node:fs";

import type { Terminal } from "./terminal";

// fixme: placeholder copy
export const PASSTHROUGH_CONFIG_LINE = "set -g allow-passthrough on";

// fixme: placeholder copy
export const PASSTHROUGH_HINT = `graphics inside tmux need passthrough. To turn it on for good, add this line to ~/.tmux.conf:\n\n  ${PASSTHROUGH_CONFIG_LINE}\n`;

// fixme: placeholder copy
const PROMPT = [
  "Graphics inside tmux need passthrough, which is off for this pane.",
  "",
  "enter to turn it on for this pane",
  "q to quit",
  "",
  "To turn it on for good, add this line to ~/.tmux.conf:",
  "",
  `  ${PASSTHROUGH_CONFIG_LINE}`,
];

const ENTER = new Set(["\r", "\n", "\x1b[13u"]);
const QUIT = new Set(["q", "Q", "\x03", "\x1b", "\x1b[99;5u", "\x1b[27u"]);

export function askToAllowPassthrough(terminal: Terminal): Promise<boolean> {
  const stdin = process.stdin;
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  fs.writeSync(1, `\x1b[?1049h\x1b[?25l\x1b[H\x1b[2J\r\n${PROMPT.map((line) => `  ${line}`).join("\r\n")}`);
  stdin.resume();
  return new Promise((resolve) => {
    const finish = (allowed: boolean) => {
      stdin.off("data", onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      fs.writeSync(1, "\x1b[H\x1b[2J\x1b[?25h\x1b[?1049l");
      resolve(allowed);
    };
    const onData = (chunk: Buffer) => {
      const key = chunk.toString("utf8");
      if (ENTER.has(key)) finish(terminal.allowPassthrough?.() ?? false);
      else if (QUIT.has(key)) finish(false);
    };
    stdin.on("data", onData);
  });
}
