import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "./png.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "gif");
const MAGENTA = "#ff00ff";
const CYAN = "#00ffff";
const YELLOW = "#ffff00";
const IMAGE = { x: 0.25, y: 0.5 };
const VIDEO = { x: 0.75, y: 0.5 };

test("an Image plays an animated GIF on a loop while a Video of the same file waits and steps", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 15000 });
  await expect(term).toHaveTitle(/video:ready/);
  await waitForColor(term, VIDEO, MAGENTA);
  for (const color of [CYAN, YELLOW, MAGENTA, CYAN]) await waitForColor(term, IMAGE, color);
  await waitForColor(term, VIDEO, MAGENTA);
  await term.press("s");
  await waitForColor(term, VIDEO, CYAN);
  await term.press("s");
  await waitForColor(term, VIDEO, YELLOW);
  await term.press("b");
  await waitForColor(term, VIDEO, CYAN);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
