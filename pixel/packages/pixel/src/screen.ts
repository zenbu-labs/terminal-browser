import fs from "node:fs";
import net from "node:net";
import { layoutStore } from "./react/devtools/stores";
import type { LayoutRect } from "./react/devtools/stores";

export const SCREEN_SOCKET_ENV = "PIXEL_SCREEN_SOCKET";

const SAME_ROW_PX = 4;
const POLL_MS = 50;

export interface DrawnNode {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function drawn(rects: Iterable<LayoutRect>): { text: string; nodes: DrawnNode[] } {
  const nodes = [...rects]
    .filter((rect): rect is LayoutRect & { text: string } => !!rect.text && rect.vw > 0 && rect.vh > 0)
    .map((rect) => ({ text: rect.text, x: rect.x, y: rect.y, w: rect.vw, h: rect.vh }))
    .sort((a, b) => (Math.abs(a.y - b.y) <= SAME_ROW_PX ? a.x - b.x : a.y - b.y));
  const lines: string[] = [];
  let row: number | null = null;
  for (const node of nodes) {
    if (row !== null && Math.abs(node.y - row) <= SAME_ROW_PX) lines[lines.length - 1] += ` ${node.text}`;
    else {
      lines.push(node.text);
      row = node.y;
    }
  }
  return { text: lines.join("\n"), nodes };
}

export function serveScreen(socketPath: string, queryLayout: () => void): () => void {
  const watchers = new Set<net.Socket>();
  const line = () => `${JSON.stringify(drawn(layoutStore.get().rects.values()))}\n`;
  let last = line();
  const unsubscribe = layoutStore.subscribe(() => {
    const next = line();
    if (next === last) return;
    last = next;
    for (const socket of watchers) socket.write(next);
  });
  const poll = setInterval(() => {
    if (watchers.size) queryLayout();
  }, POLL_MS);
  poll.unref();
  fs.rmSync(socketPath, { force: true });
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    watchers.add(socket);
    socket.on("close", () => watchers.delete(socket));
    queryLayout();
    socket.write(last);
  });
  server.on("error", () => {});
  server.listen(socketPath);
  server.unref();
  return () => {
    clearInterval(poll);
    unsubscribe();
    for (const socket of watchers) socket.destroy();
    server.close();
    fs.rmSync(socketPath, { force: true });
  };
}
