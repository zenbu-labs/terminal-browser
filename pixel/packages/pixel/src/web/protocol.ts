import type { Duplex } from "node:stream";
import type { PageHost } from "./host";
import type { SurfaceFrame } from "../react/surface";
import type { TerminalTheme } from "./session";
import type { WebViewState } from "./types";
import type { PointerShape } from "../react";
import type { AppCalls, EngineCalls, EngineOptions } from "../extensions/link";
import type { StoredExtension } from "../extensions/records";

export type PageArgs = ConstructorParameters<typeof PageHost>;
export type Layer = "page" | "popup" | "devtools";
export type Create = {
  layout: PageArgs[0];
  options: PageArgs[1];
  theme: TerminalTheme | null;
  navigationPrefix?: string;
  openWindow?: "deny" | "popup" | "navigate" | "ask";
};
export type Frame = {
  layer: Layer;
  serial: number;
  size: ReturnType<PageHost["frameSize"]>;
  pixels: SurfaceFrame;
};
export type Event =
  | { type: "frame"; frame: Frame }
  | { type: "clear"; layer: Layer }
  | { type: "state"; state: WebViewState }
  | { type: "closed" }
  | { type: "external"; url: string }
  | { type: "cursor"; cursor: PointerShape; popup?: PointerShape; devtools?: PointerShape }
  | { type: "popup"; state?: NonNullable<PageHost["popup"]>["state"] }
  | { type: "tools"; open: boolean }
  | { type: "extensions"; method: keyof AppCalls; args: unknown[] }
  | { type: "callback"; name: "onQuit" | "onOpenWindow" | "onContextMenu" | "onDownload" | "onDevtoolsAction" | "onDialog" | "onMessage" | "permission"; args: unknown[] };

type Packet<T> = { id: number; view: number; body: T } | { reply: number; result?: unknown; error?: string };

function isBitmap(value: unknown): value is { type: "frame"; frame: Frame & { pixels: { bgra: Buffer } } } {
  const event = value as Event;
  return event?.type === "frame" && "bgra" in event.frame.pixels;
}

function stripBitmap<T>(packet: Packet<T>) {
  if (!("body" in packet) || !isBitmap(packet.body)) return packet;
  const { frame } = packet.body;
  return { ...packet, body: { type: "frame", frame: { ...frame, pixels: { ...frame.pixels, bgra: null } } } };
}

export function connect<Incoming, Outgoing>(stream: Duplex, handle: (view: number, body: Incoming) => unknown, closed: (error: Error) => void) {
  let serial = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const write = (packet: Packet<Outgoing>) => {
    if (!stream.writable) return;
    const bitmap = "body" in packet && isBitmap(packet.body) ? packet.body.frame.pixels.bgra : undefined;
    const metadata = bitmap ? stripBitmap(packet) : packet;
    const payload = Buffer.from(JSON.stringify(metadata));
    const header = Buffer.allocUnsafe(8);
    header.writeUInt32LE(payload.length + (bitmap?.length ?? 0));
    header.writeUInt32LE(payload.length, 4);
    stream.cork();
    stream.write(header);
    stream.write(payload);
    if (bitmap) stream.write(bitmap);
    stream.uncork();
  };
  function dispatch(packet: Packet<Incoming>) {
    if ("reply" in packet) {
      const waiter = pending.get(packet.reply);
      pending.delete(packet.reply);
      if (packet.error !== undefined) waiter?.reject(new Error(packet.error));
      else waiter?.resolve(packet.result);
      return;
    }
    const { id, view, body } = packet;
    const run = async () => handle(view, body);
    void run().then(result => {
      if (id) write({ reply: id, result });
    }, error => {
      if (id) write({ reply: id, error: error instanceof Error ? error.message : String(error) });
      else process.emitWarning(error);
    });
  }
  const header = Buffer.allocUnsafe(8);
  let buffer = header;
  let offset = 0;
  stream.on("data", (chunk: Buffer) => {
    try {
      let pos = 0;
      while (pos < chunk.length) {
        const length = chunk.copy(buffer, offset, pos);
        pos += length;
        offset += length;
        if (offset !== buffer.length) continue;
        offset = 0;
        if (buffer === header) {
          const size = header.readUInt32LE();
          if (!size || size > 128 * 1024 * 1024) throw new Error("Invalid browser packet length");
          buffer = Buffer.allocUnsafe(size);
        } else {
          const length = header.readUInt32LE(4);
          const packet = JSON.parse(buffer.toString("utf8", 0, length), (_, value) =>
            value?.type === "Buffer" && Array.isArray(value.data) ? Buffer.from(value.data) : value);
          if (isBitmap(packet.body)) packet.body.frame.pixels.bgra = buffer.subarray(length);
          buffer = header;
          dispatch(packet);
        }
      }
    } catch (error) {
      stream.destroy(error as Error);
    }
  });
  let failure: Error | undefined;
  stream.on("error", error => { failure = error; stream.destroy(); });
  stream.once("close", () => {
    const error = failure ?? new Error("Browser connection closed");
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    closed(error);
  });
  return {
    send(view: number, body: Outgoing) { write({ id: 0, view, body }); },
    request<T>(view: number, body: Outgoing) {
      return new Promise<T>((resolve, reject) => {
        if (!stream.writable) return reject(new Error("Browser connection closed"));
        const id = ++serial;
        pending.set(id, { resolve: value => resolve(value as T), reject });
        write({ id, view, body });
      });
    },
  };
}

export const methods = [
  "hide", "blurContent", "back", "forward", "reload", "navigate", "focusContent", "focusDevtools", "setActive",
  "setAudioMuted", "setVisible", "setTerminalVisible", "setBackground", "resize", "inspect",
  "find", "findNext", "stopFind", "key", "wheel", "pointer", "paste", "pasteEvent",
  "scaleZoom", "refreshZoom", "zoom", "invalidate", "pinFrameRate", "setBackgroundThrottling", "closeDevtools", "cdp", "selectionText",
  "requestClose", "place", "sendToPage", "executeJavaScript", "restartPainting",
] as const satisfies readonly (keyof PageHost)[];

export type Command =
  | { type: "create"; config: Create }
  | { type: "startExtensions"; records: StoredExtension[]; options: EngineOptions }
  | { type: "extensions"; method: keyof EngineCalls; args: unknown[] }
  | { type: "release"; serial: number }
  | { type: "theme"; theme: TerminalTheme }
  | { type: "zoomHosts"; ids: number[]; ratio: number }
  | { type: "show" | "stop" | "clipboard" | "clearFavicons" }
  | { type: "call"; method: typeof methods[number]; args: unknown[] }
  | { type: "tools"; args: Parameters<PageHost["openDevtools"]> extends [unknown, ...infer A] ? A : never }
  | { type: "child"; target: "popup" | "devtools"; method: string; args: unknown[] };
