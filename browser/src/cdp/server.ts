import crypto from "node:crypto";
import http from "node:http";
import type { Duplex } from "node:stream";

import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import type { CdpHub } from "./hub";
import type { CdpMessage } from "./pipe";

const MAX_MESSAGE_BYTES = 512 * 1024 * 1024;
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
const BROWSER_PATH = "/devtools/browser";
const PAGE_PATH = "/devtools/page/";

export interface CdpListener {
  url: string;
  close(): void;
}

interface TargetInfo {
  targetId: string;
  type: string;
  title: string;
  url: string;
}

function sameSecret(given: string, secret: string): boolean {
  const [a, b] = [given, secret].map((value) => crypto.createHash("sha256").update(value).digest());
  return crypto.timingSafeEqual(a, b);
}

function routeOf(request: http.IncomingMessage, secret: string | null): string | null {
  const pathname = (request.url ?? "/").split("?")[0];
  if (secret === null) {
    const allowed = LOOPBACK_HOST.test(request.headers.host ?? "") && request.headers.origin === undefined;
    return allowed ? pathname : null;
  }
  const [, given, ...rest] = pathname.split("/");
  return sameSecret(given ?? "", secret) ? `/${rest.join("/")}` : null;
}

function orderTargets(targets: TargetInfo[], active: string[]): TargetInfo[] {
  const rank = new Map(active.map((id, index) => [id, index]));
  const at = (id: string) => (rank.has(id) ? (rank.get(id) as number) : Infinity);
  return [...targets].sort((a, b) => at(a.targetId) - at(b.targetId));
}

async function describe(hub: CdpHub, route: string, base: string, active: string[]): Promise<unknown> {
  const socketBase = base.replace(/^http/, "ws");
  switch (route.replace(/\/+$/, "")) {
    case "/json/version": {
      const version = await hub.call("Browser.getVersion");
      return {
        Browser: version.product,
        "Protocol-Version": version.protocolVersion,
        "User-Agent": version.userAgent,
        "V8-Version": version.jsVersion,
        webSocketDebuggerUrl: `${socketBase}${BROWSER_PATH}`,
      };
    }
    case "/json":
    case "/json/list": {
      const { targetInfos } = (await hub.call("Target.getTargets")) as unknown as { targetInfos: TargetInfo[] };
      return orderTargets(targetInfos, active).map(({ targetId, type, title, url }) => ({
        id: targetId,
        type,
        title,
        url,
        webSocketDebuggerUrl: `${socketBase}${PAGE_PATH}${targetId}`,
      }));
    }
    default:
      return null;
  }
}

function refuse(socket: Duplex) {
  socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
}

async function serveSocket(hub: CdpHub, socket: WebSocket, targetId: string | null) {
  const early: CdpMessage[] = [];
  let send: (message: CdpMessage) => void = (message) => early.push(message);
  let ended = false;
  socket.on("error", () => {});
  socket.on("close", () => (ended = true));
  socket.on("message", (data) => {
    try {
      send(JSON.parse(String(data)) as CdpMessage);
    } catch {
      socket.close(1007);
    }
  });
  try {
    const connection = await hub.connect(
      { receive: (message) => socket.send(JSON.stringify(message)), closed: () => socket.close() },
      targetId,
    );
    if (ended) {
      connection.close();
      return;
    }
    socket.on("close", () => connection.close());
    send = (message) => connection.send(message);
    early.forEach(send);
  } catch {
    socket.close(1011);
  }
}

export function listen(
  hub: CdpHub,
  { port, secret, activeTargets = () => [] }: { port: number; secret: string | null; activeTargets?: () => string[] },
): Promise<CdpListener> {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
  let base = "";
  const server = http.createServer((request, response) => {
    const route = routeOf(request, secret);
    void (route === null ? Promise.resolve(null) : describe(hub, route, base, activeTargets())).then(
      (body) => {
        response.writeHead(body === null ? 404 : 200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        response.end(body === null ? "" : JSON.stringify(body, null, 2));
      },
      () => void response.writeHead(500).end(),
    );
  });
  server.on("upgrade", (request, socket, head) => {
    const route = routeOf(request, secret);
    const page = route?.startsWith(PAGE_PATH) ? route.slice(PAGE_PATH.length) : null;
    if (route === null || (!page && route !== BROWSER_PATH && !route.startsWith(`${BROWSER_PATH}/`))) {
      refuse(socket);
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => void serveSocket(hub, client, page));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return;
      base = `http://127.0.0.1:${address.port}${secret ? `/${secret}` : ""}`;
      resolve({
        url: base,
        close() {
          server.close();
          server.closeAllConnections();
          for (const client of sockets.clients) client.terminate();
        },
      });
    });
  });
}
