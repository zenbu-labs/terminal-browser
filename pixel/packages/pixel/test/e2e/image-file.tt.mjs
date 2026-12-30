import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "./png.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "image-file");
const RED = "#ff0000";
const BLUE = "#0000ff";
const GREEN = "#00ff00";
const WHITE = "#ffffff";
const IMAGE = { x: 0.25, y: 0.5 };
const RIGHT = { x: 0.75, y: 0.5 };

async function start(launch, env = {}, image = IMAGE) {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 15000, env });
  await expect(term).toHaveTitle(/image:first/);
  await waitForColor(term, image, RED);
  await waitForColor(term, RIGHT, GREEN);
  await term.screenshot({ name: "before-rewrite" });
  return term;
}

async function stop(term) {
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
}

test("a new Image of a file that was rewritten under the same path shows the new pixels", async ({ launch }) => {
  const term = await start(launch);
  await term.press("r");
  await expect(term).toHaveTitle(/image:remounted/);
  await waitForColor(term, RIGHT, BLUE);
  await waitForColor(term, IMAGE, BLUE);
  await term.screenshot({ name: "after-rewrite" });
  await stop(term);
});

test("an Image already on screen shows its rewritten file when only a sibling repaints", async ({ launch }) => {
  const term = await start(launch);
  await term.press("s");
  await expect(term).toHaveTitle(/image:sibling/);
  await waitForColor(term, RIGHT, WHITE);
  await waitForColor(term, IMAGE, BLUE);
  await term.screenshot({ name: "after-rewrite" });
  await stop(term);
});

test("an image on screen past the first batch of file checks shows its rewritten file after a lone sibling repaint", async ({ launch }) => {
  const LAST = { x: 0.5 * (7.5 / 8), y: 0.9 };
  const term = await start(launch, { IMAGE_GRID: "40" }, LAST);
  await term.press("s");
  await expect(term).toHaveTitle(/image:sibling/);
  await waitForColor(term, RIGHT, WHITE);
  await waitForColor(term, LAST, BLUE);
  await term.screenshot({ name: "after-rewrite" });
  await stop(term);
});
