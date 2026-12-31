import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";

import { SOCKETS_DIR, ensureSocketsDir } from "shared";

type BlockingHandle = { _handle: { setBlocking(blocking: boolean): number } };

export function socketPair(): Promise<[blocking: net.Socket, other: net.Socket]> {
  ensureSocketsDir();
  const file = path.join(SOCKETS_DIR, `${crypto.randomBytes(4).toString("hex")}.sock`);
  return new Promise((resolve, reject) => {
    const other = new net.Socket();
    other.pause();
    other.once("error", reject);
    const server = net.createServer({ pauseOnConnect: true }, (blocking) => {
      server.close();
      (blocking as unknown as BlockingHandle)._handle.setBlocking(true);
      if (other.connecting) other.once("connect", () => resolve([blocking, other]));
      else resolve([blocking, other]);
    });
    server.once("error", reject);
    server.listen(file, () => other.connect(file));
  });
}
