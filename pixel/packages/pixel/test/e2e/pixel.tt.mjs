import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "./png.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "app");
const MAGENTA = "#ff00ff";
const CYAN = "#00ffff";
const YELLOW = "#ffff00";

test("pixel app draws, takes keys and clicks, resizes, and quits cleanly", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 15000 });

  await expect(term).toHaveTitle(/size:\d+x\d+ clicks:0/);
  await waitForColor(term, { x: 0.75, y: 0.75 }, MAGENTA);
  await waitForColor(term, { x: 0.25, y: 0.25 }, YELLOW);

  await term.press("a");
  await expect(term).toHaveTitle(/key:a/);
  await waitForColor(term, { x: 0.75, y: 0.75 }, CYAN);

  await term.click({ col: 10, row: 5 });
  await expect(term).toHaveTitle(/clicks:1/);
  await term.click({ col: 90, row: 25 });
  await expect(term).toHaveTitle(/clicks:1/);

  const before = (await term.screen()).title;
  await term.resize(60, 20);
  await expect(term).not.toHaveTitle(before);
  await waitForColor(term, { x: 0.75, y: 0.75 }, CYAN);

  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
  const screen = await term.screen();
  expect(screen.altScreen).toBe(false);
  expect(screen.mouseTracking).toBe(false);
});
