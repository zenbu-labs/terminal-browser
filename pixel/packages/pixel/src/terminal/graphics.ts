import fs from "node:fs";

import type { Terminal } from "./terminal";

export type GraphicsSupport = "supported" | "unsupported" | "unknown";

export const SKIP_ENV = "PIXEL_SKIP_GRAPHICS_CHECK";

export const RENDERER_ENV = "PIXEL_RENDERER";

const PROBE_ID = 4207;

const UNANSWERED_PROBE_TIMEOUT_MS = 3000;

const PANE_PIXELS_TIMEOUT_MS = 500;

function passthrough(seq: string): string {
  return `\x1bPtmux;${seq.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`;
}

function probeSequence(wrap: boolean): string {
  const probe = `\x1b_Gi=${PROBE_ID},a=q,t=d,f=24,s=1,v=1;AAAA\x1b\\\x1b[c`;
  return wrap ? passthrough(probe) : probe;
}

function graphicsReply(buffer: string): boolean | null {
  const needle = `Gi=${PROBE_ID};`;
  const at = buffer.indexOf(needle);
  if (at < 0) return null;
  const rest = buffer.slice(at + needle.length);
  if (rest.length < 2) return null;
  return rest.startsWith("OK");
}

function deviceAttributesReply(buffer: string): boolean {
  return /\x1b\[\?[\d;]*c/.test(buffer);
}

/**
 * Decides what a probe buffer says so far. `null` means the probe is still
 * waiting: under tmux the wrapped DA1 probe is answered by tmux itself before
 * the outer terminal's kitty reply can come back through passthrough, so that
 * early DA1 must not end the probe as unsupported.
 */
export function evaluateGraphicsProbe(buffer: string, wrapped: boolean): GraphicsSupport | null {
  const reply = graphicsReply(buffer);
  if (reply !== null) return reply ? "supported" : "unsupported";
  if (!wrapped && deviceAttributesReply(buffer)) return "unsupported";
  return null;
}

const SAVE_CURSOR = "\x1b7";

// Terminals without graphics support may print the probe's payload as plain text.
function eraseEchoedProbe() {
  try {
    fs.writeSync(1, "\x1b8\x1b[J");
  } catch { }
}

export function probeGraphics(terminal: Terminal | null): Promise<GraphicsSupport> {
  const stdin = process.stdin;
  if (!stdin.isTTY || !process.stdout.isTTY || !stdin.setRawMode) {
    return Promise.resolve("unknown");
  }

  const wasRaw = stdin.isRaw;

  return new Promise<GraphicsSupport>((resolve) => {
    let buffer = "";
    let timer: NodeJS.Timeout | null = null;
    let done = false;
    const wrapped = terminal?.wrapper === "tmux";

    const finish = (graphics: GraphicsSupport) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      stdin.off("data", onData);
      try {
        if (!wasRaw) stdin.setRawMode?.(false);
      } catch { }
      if (!stdin.isPaused()) stdin.pause();
      if (graphics !== "supported") eraseEchoedProbe();
      resolve(graphics);
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("binary");
      const outcome = evaluateGraphicsProbe(buffer, wrapped);
      if (outcome) return finish(outcome);
      if (buffer.length > 1024) finish("unknown");
    };

    try {
      stdin.setRawMode(true);
    } catch {
      return finish("unknown");
    }
    stdin.resume();
    stdin.on("data", onData);

    timer = setTimeout(() => {
      finish(evaluateGraphicsProbe(buffer, wrapped) ?? "unknown");
    }, UNANSWERED_PROBE_TIMEOUT_MS);

    try {
      fs.writeSync(1, `${SAVE_CURSOR}${probeSequence(wrapped)}`);
    } catch {
      finish("unknown");
    }
  });
}

export function panePixels(): Promise<{ width: number; height: number } | null> {
  const stdin = process.stdin;
  if (!stdin.isTTY || !process.stdout.isTTY || !stdin.setRawMode) return Promise.resolve(null);

  const wasRaw = stdin.isRaw;
  return new Promise((resolve) => {
    let buffer = "";
    let timer: NodeJS.Timeout | null = null;
    let done = false;

    const finish = (value: { width: number; height: number } | null) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      stdin.off("data", onData);
      try {
        if (!wasRaw) stdin.setRawMode?.(false);
      } catch { }
      if (!stdin.isPaused()) stdin.pause();
      resolve(value);
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("binary");
      const reply = /\x1b\[4;(\d+);(\d+)t/.exec(buffer);
      if (reply) finish({ width: Number(reply[2]), height: Number(reply[1]) });
    };

    try {
      stdin.setRawMode(true);
    } catch {
      return finish(null);
    }
    stdin.resume();
    stdin.on("data", onData);
    timer = setTimeout(() => finish(null), PANE_PIXELS_TIMEOUT_MS);

    try {
      fs.writeSync(1, "\x1b[14t");
    } catch {
      finish(null);
    }
  });
}
