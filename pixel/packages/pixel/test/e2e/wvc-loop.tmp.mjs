import path from "node:path";
import fs from "node:fs";
import { test, expect } from "testingterm";
const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "wvc-trace");
for (let i = 0; i < 40; i++) {
  test(`run ${i}`, async ({ launch }) => {
    const home = path.resolve(`e2e-artifacts/homes/h${i}`);
    fs.mkdirSync(home, { recursive: true });
    const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, env: { HOME: home, PIXEL_DEBUG: "1" }, timeout: 15000 });
    await expect(term).toHaveTitle(/web:off page:(?!none)/);
    await term.press("ctrl+c");
    await expect(term).toHaveExited({ code: 0 });
  });
}
