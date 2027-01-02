import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "typed-early");

test("keys typed before an app's first render reach the page it opens", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 15000 });

  await expect(term).toHaveTitle(/^busy$/);
  await term.type("startingup");
  await expect(term).toHaveTitle(/^typed:startingup$/);
});
