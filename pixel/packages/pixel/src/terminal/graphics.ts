import fs from "node:fs";

import type { Terminal } from "./terminal";

export type GraphicsSupport = "supported" | "unsupported" | "unknown";

export const SKIP_ENV = "PIXEL_SKIP_GRAPHICS_CHECK";

export const RENDERER_ENV = "PIXEL_RENDERER";

const PROBE_ID = 4207;

const UNANSWERED_PROBE_TIMEOUT_MS = 3000;

const PROBE_RETRY_MS = 250;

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

function countAnswers(buffer: string): number {
  return buffer.match(/\x1b\[\?[\d;]*c/g)?.length ?? 0;
}

function countGraphicsReplies(buffer: string): number {
  return buffer.match(new RegExp(`Gi=${PROBE_ID};.{2}`, "g"))?.length ?? 0;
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
  if (!wrapped && countAnswers(buffer) > 0) return "unsupported";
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
    let retry: NodeJS.Timeout | null = null;
    let sent = 0;
    let settling = false;
    let done = false;
    const inTmux = terminal?.wrapper === "tmux";

    const finish = (graphics: GraphicsSupport) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (retry) clearTimeout(retry);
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
      const outcome = evaluateGraphicsProbe(buffer, inTmux);
      if (outcome !== null) {
        if (!inTmux) return finish(outcome);
        if (countGraphicsReplies(buffer) >= sent) return finish(outcome);
        if (settling) return;
        settling = true;
        if (timer) clearTimeout(timer);
        if (retry) clearTimeout(retry);
        // tmux types a late reply into the app, so wait for the rest. They arrive as far apart as the probes were sent.
        timer = setTimeout(() => finish(outcome), sent * PROBE_RETRY_MS);
        return;
      }
      if (buffer.length > 1024) finish("unknown");
    };

    const send = () => {
      try {
        fs.writeSync(1, `${sent === 0 ? SAVE_CURSOR : ""}${probeSequence(inTmux)}`);
      } catch {
        return finish("unknown");
      }
      sent++;
      // tmux on a busy machine can drop the probe before it reaches the terminal.
      if (inTmux) retry = setTimeout(send, PROBE_RETRY_MS);
    };

    try {
      stdin.setRawMode(true);
    } catch {
      return finish("unknown");
    }
    stdin.resume();
    stdin.on("data", onData);

    timer = setTimeout(() => {
      finish(evaluateGraphicsProbe(buffer, inTmux) ?? "unknown");
    }, UNANSWERED_PROBE_TIMEOUT_MS);

    send();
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
