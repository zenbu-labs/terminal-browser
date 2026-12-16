import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "click-chain");
const WORD = { col: 7, row: 0 };
const ROW = { col: 1, row: 1 };

test("a press on something else breaks a double click, so escape still reaches the app", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 15000 });
  await expect(term).toHaveTitle(/clicks:0 escapes:0/);
  await term.click(WORD);
  await term.click(ROW);
  await term.click(WORD);
  await term.press("Escape");
  await expect(term).toHaveTitle(/clicks:3 escapes:1/);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
