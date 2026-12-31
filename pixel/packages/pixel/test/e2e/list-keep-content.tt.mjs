import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "list-keep-content");

test("text on screen stays put when a box above it in the same row opens and closes", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 50, rows: 20, isolate: true, timeout: 5000 });
  await expect(term).toHaveTitle("box of 1, line 14 on row 15", { timeout: 15000 });
  await term.press("s");
  await expect(term).toHaveTitle("box of 1, line 14 on row 7");
  for (const rows of [12, 1]) {
    await term.press("o");
    await expect(term).toHaveTitle(`box of ${rows}, line 14 on row 7`);
  }
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
