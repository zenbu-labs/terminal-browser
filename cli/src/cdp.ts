import net from "node:net";

import { DAEMON_SOCKET, ensureSocketsDir } from "shared";

interface Reply {
  ok?: boolean;
  url?: string;
  error?: string;
}

const REPLY_TIMEOUT_MS = 10_000;

function ask(request: Record<string, unknown>): Promise<{ url: string; connection: net.Socket }> {
  return new Promise((resolve, reject) => {
    ensureSocketsDir();
    const connection = net.connect(DAEMON_SOCKET);
    const fail = (message: string) => {
      connection.destroy();
      reject(new Error(message));
    };
    // fixme: placeholder copy
    const timer = setTimeout(() => fail("the browser did not answer"), REPLY_TIMEOUT_MS);
    // fixme: placeholder copy
    connection.once("error", () => fail("no terminal browsers running — start one with: terminal-browser open"));
    let buffer = "";
    connection.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (!buffer.includes("\n")) return;
      clearTimeout(timer);
      connection.removeAllListeners("data");
      const reply = JSON.parse(buffer.slice(0, buffer.indexOf("\n"))) as Reply;
      if (reply.ok && reply.url) resolve({ url: reply.url, connection });
      // fixme: placeholder copy
      else fail(reply.error ?? "the browser refused");
    });
    connection.write(`${JSON.stringify(request)}\n`);
  });
}

function webSocketUrl(url: string): string {
  return `${url.replace(/^http/, "ws")}/devtools/browser`;
}

export async function browserWebSocketUrl(): Promise<string> {
  const { url, connection } = await ask({ cmd: "cdp" });
  connection.destroy();
  return webSocketUrl(url);
}

export async function cdpCommand({ port, json }: { port: number | null; json: boolean }): Promise<number> {
  const { url, connection } = await ask(port === null ? { cmd: "cdp" } : { cmd: "cdp-port", port });
  const webSocketDebuggerUrl = webSocketUrl(url);
  process.stdout.write(json ? `${JSON.stringify({ url, webSocketDebuggerUrl }, null, 2)}\n` : `${port === null ? webSocketDebuggerUrl : url}\n`);
  if (port === null) {
    connection.destroy();
    return 0;
  }
  // fixme: placeholder copy
  process.stderr.write("Any program on this computer can control the browser through this port until you press ctrl+c.\n");
  await new Promise<void>((resolve) => connection.once("close", () => resolve()));
  return 0;
}
