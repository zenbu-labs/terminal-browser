import fs from "node:fs";
import net from "node:net";
import path from "node:path";

export const PHASE = { none: 0, began: 1, stationary: 2, changed: 4, ended: 8, cancelled: 16, mayBegin: 32 };

export function swipe(deltas, at) {
  return [
    ...deltas.map((dy, i) => ({ dy, phase: i === 0 ? PHASE.began : PHASE.changed, at })),
    { dy: 0, phase: PHASE.ended, at },
  ];
}

export function coast(deltas, at) {
  return [
    ...deltas.map((dy, i) => ({ dy, momentum: i === 0 ? PHASE.began : PHASE.changed, at })),
    { dy: 0, momentum: PHASE.ended, at },
  ];
}

export function travel(frames) {
  return frames.reduce((sum, frame) => sum + frame.dy, 0);
}

export async function trackpad({ scale = 2 } = {}) {
  const dir = fs.mkdtempSync("/tmp/tb-pad-");
  const socket = path.join(dir, "trackpad.sock");
  const clients = new Map();
  const positions = [];

  const server = net.createServer((client) => {
    clients.set(client, false);
    client.write(`scale ${scale}\n`);
    let pending = "";
    client.on("data", (chunk) => {
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line !== "positions 1" && line !== "positions 0") continue;
        const armed = line === "positions 1";
        positions.push(armed);
        if (clients.has(client)) clients.set(client, armed);
      }
    });
    client.on("error", () => {});
    client.on("close", () => clients.delete(client));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });

  function send(line, { armedOnly = false } = {}) {
    const targets = [...clients].filter(([, armed]) => armed || !armedOnly).map(([client]) => client);
    return Promise.all(targets.map((client) => new Promise((resolve) => client.write(`${line}\n`, () => resolve()))));
  }

  return {
    socket,
    positions,
    get connected() {
      return clients.size;
    },
    get armed() {
      return [...clients.values()].filter(Boolean).length;
    },
    cursor([x, y]) {
      return send(`m ${x} ${y}`, { armedOnly: true });
    },
    window(rect) {
      return send(rect ? `w ${rect.join(" ")}` : "w none");
    },
    scroll({ dy = 0, dx = 0, phase = PHASE.none, momentum = PHASE.none, precise = true, at }) {
      return send(`s ${dy} ${phase} ${momentum} ${precise ? 1 : 0} ${dx} ${at[0]} ${at[1]}`);
    },
    pinch(magnification, [x, y]) {
      return send(`z ${magnification} ${x} ${y}`);
    },
    async play(frames, { interval = 8, each = async () => {} } = {}) {
      for (const frame of frames) {
        await this.scroll(frame);
        await each(frame);
        await new Promise((resolve) => setTimeout(resolve, interval));
      }
    },
    async close() {
      for (const client of clients.keys()) client.destroy();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
