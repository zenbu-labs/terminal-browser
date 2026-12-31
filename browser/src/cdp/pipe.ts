import net from "node:net";

import { CDP_FD_ENV } from "shared";

export interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { code?: number; message: string };
}

export interface CdpTransport {
  send(message: CdpMessage): void;
  onMessage(listener: (message: CdpMessage) => void): void;
}

export function splitMessages(onMessage: (text: string) => void): (chunk: Buffer) => void {
  let parts: Buffer[] = [];
  return (chunk) => {
    let start = 0;
    let end = chunk.indexOf(0);
    while (end !== -1) {
      parts.push(chunk.subarray(start, end));
      const text = Buffer.concat(parts).toString("utf8");
      parts = [];
      onMessage(text);
      start = end + 1;
      end = chunk.indexOf(0, start);
    }
    if (start < chunk.length) parts.push(chunk.subarray(start));
  };
}

export function claimCdpPipe(): (() => CdpTransport) | null {
  const fd = Number(process.env[CDP_FD_ENV]);
  delete process.env[CDP_FD_ENV];
  if (!fd) return null;
  return () => {
    const socket = new net.Socket({ fd, readable: true, writable: true });
    socket.on("error", () => {});
    return {
      send: (message) => void socket.write(`${JSON.stringify(message)}\0`),
      onMessage: (listener) =>
        void socket.on("data", splitMessages((text) => {
          let message: CdpMessage;
          try {
            message = JSON.parse(text) as CdpMessage;
          } catch {
            return;
          }
          try {
            listener(message);
          } catch (error) {
            process.stderr.write(`cdp hub error: ${error instanceof Error ? error.stack : String(error)}\n`);
          }
        })),
    };
  };
}
