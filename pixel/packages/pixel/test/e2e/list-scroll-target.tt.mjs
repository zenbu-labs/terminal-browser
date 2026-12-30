import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "list-scroll-target");

function open(launch, ...args) {
  return launch(["node", PIXEL, APP, "--", ...args], { cols: 50, rows: 20, isolate: true, timeout: 5000 });
}

async function close(term) {
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
}

test("scrolling to the end of a list that just opened shows its last row", async ({ launch }) => {
  const term = open(launch, "end");
  await expect(term).toHaveTitle("row 59 shown", { timeout: 15000 });
  await term.waitForStable(300);
  await term.screenshot({ name: "end" });
  await close(term);
});

for (const row of [0, 20, 31, 45, 52, 57]) {
  test(`scrolling row ${row} of a list that just opened into view shows it`, async ({ launch }) => {
    const term = open(launch, "row", String(row));
    await expect(term).toHaveTitle(`row ${row} shown`, { timeout: 15000 });
    await term.waitForStable(300);
    await term.screenshot({ name: `row-${row}` });
    await close(term);
  });
}

test("the nearest alignment keeps the selected row shown while it moves through a list", async ({ launch }) => {
  const term = open(launch, "nearest", "59");
  await expect(term).toHaveTitle("row 59 shown", { timeout: 15000 });
  for (let row = 58; row >= 0; row--) {
    await term.press("Up");
    await expect(term).toHaveTitle(`row ${row} shown`);
  }
  for (let row = 1; row < 20; row++) {
    await term.press("Down");
    await expect(term).toHaveTitle(`row ${row} shown`);
  }
  await term.waitForStable(300);
  await term.screenshot({ name: "nearest" });
  await close(term);
});
