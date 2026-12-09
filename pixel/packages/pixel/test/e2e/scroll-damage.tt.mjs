import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "testingterm";
import { readPng } from "./png.mjs";
import { Screen, screenSocketPath } from "./screen.mjs";
import { start } from "./terminals.mjs";

const APP = path.resolve(import.meta.dirname, "lists");
const IGNORE_THIS_MACS_TRACKPAD = { NATIVE_SCROLL_SOCKET_HELPER: path.join(APP, "no-trackpad-helper") };
const PALETTES = {
  a: ["#802020", "#208020", "#202080", "#808020"],
  b: ["#208080", "#802080", "#604020", "#206040"],
  c: ["#c06000", "#0060c0", "#60c000"],
};

const PRESENTERS = [
  { name: "frames patched in place", env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.3.0" } },
  { name: "whole frames", env: {} },
];

const offset = (text, list) => Number(text.match(new RegExp(`${list}:(\\d+)`))[1]);

for (const presenter of PRESENTERS) {
  // fixme: placeholder copy
  test(`scrolled lists draw exactly what a full repaint draws, ${presenter.name}`, async ({ launch }) => {
    const socket = screenSocketPath();
    const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pixel-damage-")), "verify.log");
    const { term } = start(launch, { env: presenter.env }, { app: APP, env: { PIXEL_SCREEN_SOCKET: socket, PIXEL_VERIFY_DAMAGE: "1", PIXEL_VERIFY_DAMAGE_LOG: log, ...IGNORE_THIS_MACS_TRACKPAD } });
    const screen = new Screen(socket);
    try {
      const { padding } = await term.info();
      const at = (node, fx = 0.5, fy = 0.5) => ({ x: padding + node.x + node.w * fx, y: padding + node.y + node.h * fy });
      const status = async () => (await screen.node(/^a:\d+ b:\d+ c:\d+ modal:/)).text;
      const awayFromRows = async () => term.move(at(await screen.node(/^a:\d+ b:/), 0.1));
      const burst = async (point, lines, ticks) => {
        for (let i = 0; i < ticks; i++) await term.wheel(lines, point);
      };
      const settled = async (list, moved) => {
        const before = await status();
        await screen.until((drawn) => {
          const line = drawn.nodes.find((node) => /^a:\d+ b:/.test(node.text))?.text;
          return line && moved(offset(line, list), offset(before, list)) && line;
        }, `${list} to scroll`);
        await screen.settledNode(/^a:\d+ b:/);
      };
      const rowColorsMatch = async (list, count = 3) => {
        await awayFromRows();
        const deadline = Date.now() + 10000;
        let wrong = [];
        while (Date.now() < deadline) {
          const drawn = await screen.until((d) => d, "a frame");
          const rows = drawn.nodes.filter((node) => new RegExp(`^${list} \\d{3}$`).test(node.text)).slice(1, 1 + count);
          const shot = readPng((await term.screenshot({ name: "rows" })).path);
          wrong = rows
            .map((row) => ({ row, at: { x: padding + row.x - 8, y: padding + row.y + row.h / 2 }, color: PALETTES[list][Number(row.text.slice(2)) % PALETTES[list].length] }))
            .map((want) => ({ ...want, saw: shot.hexAt(want.at.x, want.at.y) }))
            .filter((want) => want.saw !== want.color)
            .map((want) => `${want.row.text} ${want.color} at ${Math.round(want.at.x)},${Math.round(want.at.y)} (saw ${want.saw})`);
          if (rows.length === count && !wrong.length) return;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        // fixme: placeholder copy
        throw new Error(`expected ${count} rows of list ${list} in their own colors: ${wrong.join(", ") || "too few rows on screen"}`);
      };

      const firstA = await screen.node("a 003");
      const firstB = await screen.node("b 003");
      await rowColorsMatch("a");

      await burst(at(firstA), 3, 25);
      await settled("a", (now, was) => now > was);
      await rowColorsMatch("a");
      await rowColorsMatch("b");

      await burst(at(firstA), -2, 10);
      await settled("a", (now, was) => now < was);
      await rowColorsMatch("a");

      for (let i = 0; i < 12; i++) {
        await term.move(at(firstB, 0.5, 0.5 + i));
        await term.wheel(2, at(firstB, 0.5, 0.5 + i));
      }
      await settled("b", (now, was) => now > was);
      await rowColorsMatch("b");

      await term.press("m");
      await screen.node(/modal:on/);
      const modalRow = await screen.node("c 002");
      await burst(at(modalRow), 3, 15);
      await settled("c", (now, was) => now > was);
      await rowColorsMatch("c");

      const under = { x: padding + firstA.x + 8, y: padding + firstA.y + firstA.h * 0.5 };
      await burst(under, 3, 15);
      await settled("a", (now, was) => now > was);
      await rowColorsMatch("a");

      await term.press("m");
      await screen.node(/modal:off/);
      await rowColorsMatch("a");
      await rowColorsMatch("b");

      await term.press("ctrl+q");
      await expect(term).toHaveExited({ code: 0 });
    } finally {
      screen.close();
      fs.rmSync(path.dirname(socket), { recursive: true, force: true });
    }
    const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    // fixme: placeholder copy
    expect(lines.length > 0).toBe(true);
    const mismatches = lines.filter((line) => line.includes("MISMATCH"));
    // fixme: placeholder copy
    if (mismatches.length) throw new Error(`${mismatches.length} frames differed from a full repaint:\n${mismatches.slice(0, 10).join("\n")}`);
  });
}
