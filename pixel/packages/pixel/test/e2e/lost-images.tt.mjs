import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "./png.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "lost-images");
const TILES = { x: 0.25, y: 0.5 };
const LIST = { x: 0.9, y: 0.5 };
const MAGENTA = "#ff00ff";
const CYAN = "#00ffff";

async function openThenLoseImages(launch) {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 15000, theme: { background: "#000000" } });
  await waitForColor(term, TILES, MAGENTA);
  await waitForColor(term, LIST, CYAN);
  await term.press("x");
  await expect(term).toHaveTitle("images deleted");
  await waitForColor(term, TILES, "#000000");
  await waitForColor(term, LIST, "#000000");
  return term;
}

async function expectPicture(term) {
  await waitForColor(term, TILES, MAGENTA);
  await waitForColor(term, LIST, CYAN);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
}

test("an app whose images the terminal dropped draws them again when it gets focus", async ({ launch }) => {
  const term = await openThenLoseImages(launch);
  await term.focus(false);
  await expect(term).toHaveTitle("unfocused");
  await term.focus(true);
  await expectPicture(term);
});

test("an app whose images the terminal dropped draws them again when it is shown", async ({ launch }) => {
  const term = await openThenLoseImages(launch);
  await term.setVisible(false);
  await term.setVisible(true);
  await expectPicture(term);
});

test("an app opened in the background draws lost images again the first time it gets focus", async ({ launch }) => {
  const term = await openThenLoseImages(launch);
  await term.focus(true);
  await expectPicture(term);
});
