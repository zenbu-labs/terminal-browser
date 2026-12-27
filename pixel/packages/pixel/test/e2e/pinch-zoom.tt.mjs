import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "testingterm";
import { readPng } from "./png.mjs";
import { Screen, screenSocketPath } from "./screen.mjs";
import { start } from "./terminals.mjs";

const APP = path.resolve(import.meta.dirname, "pinch-zoom");
const GHOSTTY = { env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.3.0" } };

async function trackpad(socket) {
  const clients = new Set();
  const server = net.createServer((client) => {
    clients.add(client);
    client.on("error", () => {});
    client.on("data", () => {});
    client.write("scale 1\n");
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  return {
    send: (line) => clients.forEach((client) => client.write(`${line}\n`)),
    close: () => {
      clients.forEach((client) => client.destroy());
      server.close();
    },
  };
}

test("a pinch magnifies the zoomable box under the pointer and nothing else", async ({ launch }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-zoom-"));
  const log = path.join(dir, "verify.log");
  const joined = path.join(dir, "pad.sock");
  const pad = await trackpad(joined);
  const socket = screenSocketPath();
  const { term } = start(launch, GHOSTTY, { app: APP, env: { PIXEL_SCREEN_SOCKET: socket, PIXEL_VERIFY_DAMAGE: "1", PIXEL_VERIFY_DAMAGE_LOG: log, TRACKPAD_SOCKET: joined } });
  const screen = new Screen(socket);
  try {
    const { padding } = await term.info();
    const center = (node) => ({ x: Math.round(padding + node.x + node.w / 2), y: Math.round(padding + node.y + node.h / 2) });
    const zoomable = center(await screen.node("zoomable Row 6: the quick brown fox"));
    const plain = center(await screen.node("plain Row 6: the quick brown fox"));
    const below = center(await screen.node("zoomable Row 7: the quick brown fox"));
    const rest = async (at) => {
      for (const step of [2, 1, 0]) {
        pad.send(`m ${at.x + step} ${at.y}`);
        await term.move({ x: at.x + step, y: at.y });
      }
    };
    const pinch = async (at, factor) => {
      for (let n = 0; n < 10; n++) {
        pad.send(`z ${factor ** (1 / 10) - 1} ${at.x} ${at.y}`);
        await term.waitForStable(20);
      }
    };
    const look = async () => {
      const image = readPng((await term.screenshot({ name: "look", cursor: false })).path);
      const half = Math.floor(image.width / 2);
      const side = (from, to) => {
        const seen = [];
        for (let y = 0; y < image.height; y += 2) for (let x = from; x < to; x += 2) seen.push(image.hexAt(x, y));
        return seen.join(" ");
      };
      return { left: side(0, half - 12), right: side(half + 12, image.width) };
    };
    const settled = async (what, check) => {
      const deadline = Date.now() + 10_000;
      let last = await look();
      for (;;) {
        const now = await look();
        if (check(now) && now.left === last.left && now.right === last.right) return now;
        // fixme: placeholder copy
        if (Date.now() > deadline) throw new Error(`expected ${what} within 10s`);
        last = now;
      }
    };

    const resting = await look();
    await rest(plain);
    await settled("the plain row to light up", (seen) => seen.right !== resting.right);
    await pinch(plain, 2);
    await rest(zoomable);
    const hovered = await settled("the zoomable row to light up", (seen) => seen.left !== resting.left && seen.right === resting.right);
    await term.screenshot({ name: "1-pointer-over-the-zoomable-list" });

    await pinch(zoomable, 2);
    const zoomed = await settled("the zoomable list to grow", (seen) => seen.left !== hovered.left);
    expect(zoomed.right === resting.right).toBe(true);
    await term.screenshot({ name: "2-zoomed" });

    await term.click({ x: below.x, y: zoomable.y + (below.y - zoomable.y) * 2 });
    await expect(term).toHaveTitle("picked:zoomable 7");
    await term.click({ x: below.x, y: zoomable.y + Math.round((below.y - zoomable.y) * 0.8) });
    await expect(term).toHaveTitle("picked:zoomable 6");
    await term.screenshot({ name: "3-picked-a-magnified-row" });

    await rest(zoomable);
    await pinch(zoomable, 1 / 4);
    const top = (seen) => seen.left.slice(0, Math.floor(seen.left.length * 0.9));
    await settled("the zoomable list to return to its own size", (seen) => top(seen) === top(hovered));
    await term.screenshot({ name: "4-zoomed-back-out" });

    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    expect(lines.filter((line) => line.includes("MISMATCH"))).toEqual([]);
    expect(lines.some((line) => line.includes(" ok"))).toBe(true);
    await term.press("ctrl+c");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
    pad.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, { timeout: 60_000 });
