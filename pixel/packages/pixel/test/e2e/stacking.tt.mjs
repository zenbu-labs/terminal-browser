import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "stacking");
const EDIT = { col: 3, row: 4 };
const SPILL_OVER_AFTER = { col: 3, row: 9 };
const COVER_OVER_INPUT = { col: 3, row: 12 };
const INPUT = { col: 50, row: 13 };
const UPPER_OVER_LOWER = { col: 3, row: 17 };

function open(launch) {
  return launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 15000 });
}

test("an absolutely positioned child takes the click over a later sibling it overlaps", async ({ launch }) => {
  const term = open(launch);
  await expect(term).toHaveTitle(/clicked:none/);
  await term.click(EDIT);
  await expect(term).toHaveTitle(/clicked:edit /);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});

test("an absolutely positioned child is hovered instead of the later sibling it overlaps", async ({ launch }) => {
  const term = open(launch);
  await expect(term).toHaveTitle(/hovered:none/);
  await term.move({ col: 50, row: 25 });
  await term.move(EDIT);
  await expect(term).toHaveTitle(/hovered:edit /);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});

test("a normal-flow child that overflows stays under the later sibling", async ({ launch }) => {
  const term = open(launch);
  await expect(term).toHaveTitle(/clicked:none/);
  await term.click(SPILL_OVER_AFTER);
  await expect(term).toHaveTitle(/clicked:after /);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});

test("pressing a raised box does not focus a later input it covers", async ({ launch }) => {
  const term = open(launch);
  await expect(term).toHaveTitle(/typed:none/);
  await term.click(COVER_OVER_INPUT);
  await term.type("a");
  await term.click(INPUT);
  await term.type("b");
  await expect(term).toHaveTitle(/typed:b /);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});

test("the wheel scrolls a raised scroller over a later one", async ({ launch }) => {
  const term = open(launch);
  await expect(term).toHaveTitle(/upper:0 lower:0/);
  await term.wheel(3, UPPER_OVER_LOWER);
  await expect(term).toHaveTitle(/upper:[1-9]\d* lower:0$/);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
