import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "webview-wheel");
const AT = { x: 200, y: 150 };

async function open(launch) {
  const term = launch(["node", PIXEL, APP], { cols: 60, rows: 20, isolate: true, timeout: 8000 });
  await expect(term).toHaveTitle(/channels:ready wheels:0/, { timeout: 30000 });
  await term.move(AT);
  return term;
}

test("the wheel scrolls the page and leaves the box around it still", async ({ launch }) => {
  const term = await open(launch);
  await term.wheel(3, AT);
  await expect(term).toHaveTitle(/channels:ready,wheels wheels:[1-9]/);
  await term.waitForStable(300);
  await expect(term).toHaveTitle(/scrolled:false/);
});

test("passWheel scrolls the box and sends the page nothing", async ({ launch }) => {
  const term = await open(launch);
  await term.press("p");
  await expect(term).toHaveTitle(/mode:parent/);
  await term.wheel(3, AT);
  await expect(term).toHaveTitle(/wheels:0 scrolled:true/);
});

test("a passWheel function decides for every wheel event", async ({ launch }) => {
  const term = await open(launch);
  await term.press("d");
  await expect(term).toHaveTitle(/mode:down/);
  await term.wheel(3, AT);
  await expect(term).toHaveTitle(/wheels:0 scrolled:true/);
  await term.wheel(-1, AT);
  await expect(term).toHaveTitle(/wheels:1 scrolled:true/);
});
