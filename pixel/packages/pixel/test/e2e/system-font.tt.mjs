import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "system-font");

test("system-ui text draws a heading, body, bold and italic line", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 96, rows: 9, fontSize: 14, isolate: true, timeout: 30000 });
  await expect(term).toHaveTitle(/^widths heading:\d+ regular:\d+ bold:\d+ italic:\d+$/, { timeout: 20000 });
  const { title } = await term.screen();
  const width = Object.fromEntries([...title.matchAll(/(\w+):(\d+)/g)].map((m) => [m[1], Number(m[2])]));
  expect(width.regular).toBeGreaterThan(0);
  expect(width.bold).toBeGreaterThan(0);
  await term.screenshot({ name: "system-font" });
});
