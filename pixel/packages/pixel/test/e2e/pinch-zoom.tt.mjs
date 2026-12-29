import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "testingterm";
import { readPng } from "./png.mjs";
import { Screen, screenSocketPath } from "./screen.mjs";
import { start } from "./terminals.mjs";

const APP = path.resolve(import.meta.dirname, "pinch-zoom");
const ROW_COLOR = "#24283b";
const POINTER_STEPS = 12;
const POINTER_STEP_MS = 16;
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
    let pinched = 1;
    const pinch = async (at, factor) => {
      for (let n = 0; n < 10; n++) {
        pad.send(`z ${factor ** (1 / 10) - 1} ${at.x} ${at.y}`);
        await term.waitForStable(20);
      }
      pinched *= factor;
      await expect(term).toHaveTitle(new RegExp(` pinched:${pinched.toFixed(1)}$`));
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

    const resting = await settled("both lists to be drawn", (seen) => seen.left.includes(ROW_COLOR) && seen.right.includes(ROW_COLOR));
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
    await expect(term).toHaveTitle(/^picked:zoomable 7 /);
    await term.click({ x: below.x, y: zoomable.y + Math.round((below.y - zoomable.y) * 0.8) });
    await expect(term).toHaveTitle(/^picked:zoomable 6 /);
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

async function tabs(launch, capabilities) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-tabs-"));
  const joined = path.join(dir, "pad.sock");
  const pad = await trackpad(joined);
  const open = async () => {
    const socket = screenSocketPath();
    const { term } = start(launch, { ...GHOSTTY, capabilities }, { app: APP, env: { PIXEL_SCREEN_SOCKET: socket, TRACKPAD_SOCKET: joined } });
    const screen = new Screen(socket);
    const row = await screen.node("zoomable Row 6: the quick brown fox");
    const { padding } = await term.info();
    return { term, screen, at: { x: Math.round(padding + row.x + row.w / 2), y: Math.round(padding + row.y + row.h / 2) } };
  };
  const look = async (tab, name) => {
    await tab.term.waitForStable(100);
    return fs.readFileSync((await tab.term.screenshot({ name, cursor: false })).path).toString("base64");
  };
  const [first, second] = await Promise.all([open(), open()]);
  const { at } = first;
  const point = async (tab) => {
    for (let x = POINTER_STEPS; x >= 0; x--) {
      pad.send(`m ${at.x + x} ${at.y}`);
      await tab.term.move({ x: at.x + x, y: at.y });
      await new Promise((resolve) => setTimeout(resolve, POINTER_STEP_MS));
    }
  };
  return {
    first,
    second,
    point,
    pinch: async () => {
      for (let n = 0; n < 10; n++) {
        pad.send(`z ${2 ** (1 / 10) - 1} ${at.x} ${at.y}`);
        await Promise.all([first.term.waitForStable(20), second.term.waitForStable(20)]);
      }
    },
    look,
    changed: async (tab, before, name) => {
      const deadline = Date.now() + 10_000;
      let last = await look(tab, name);
      for (;;) {
        const now = await look(tab, name);
        if (now !== before && now === last) return now;
        // fixme: placeholder copy
        if (Date.now() > deadline) throw new Error(`expected ${name} to change within 10s`);
        last = now;
      }
    },
    close: () => {
      first.screen.close();
      second.screen.close();
      pad.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("a pinch zooms only the tab on screen when a background tab is in the same spot", async ({ launch }) => {
  const { first, second, point, pinch, look, changed, close } = await tabs(launch);
  try {
    const resting = await look(first, "0-resting");
    await point(first);
    const hovered = await changed(first, resting, "0-first-hovered");
    await first.term.focus(false);
    const background = await changed(first, hovered, "1-background-before");
    await point(second);
    const shown = await changed(second, resting, "1-shown-before");
    await pinch();
    const zoomed = await changed(second, shown, "2-shown-after");
    expect((await look(first, "2-background-after")) === background).toBe(true);

    await second.term.focus(false);
    const left = await changed(second, zoomed, "3-now-background-before");
    await first.term.focus(true);
    const back = await changed(first, background, "3-now-shown-before");
    await pinch();
    await changed(first, back, "4-now-shown-after");
    expect((await look(second, "4-now-background-after")) === left).toBe(true);
  } finally {
    close();
  }
}, { timeout: 60_000 });

test("a tab that misses the pointer's moves ignores a pinch when the terminal reports no focus", async ({ launch }) => {
  const { first, second, point, pinch, look, changed, close } = await tabs(launch, { focusEvents: false });
  try {
    const resting = await look(first, "resting");
    await point(first);
    const background = await changed(first, resting, "background-before");
    await point(second);
    const shown = await changed(second, resting, "shown-before");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await pinch();
    await changed(second, shown, "shown-after");
    expect((await look(first, "background-after")) === background).toBe(true);
  } finally {
    close();
  }
}, { timeout: 60_000 });
