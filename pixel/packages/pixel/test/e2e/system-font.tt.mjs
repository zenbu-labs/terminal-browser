import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "system-font");
const MACOS_REGULAR_WIDTH = { 14: 982, 18: 1217 };

for (const [fontSize, macosWidth] of Object.entries(MACOS_REGULAR_WIDTH)) {
  test(`system-ui text draws a heading, body, bold and italic line at ${fontSize}pt`, async ({ launch }) => {
    const term = launch(["node", PIXEL, APP], { cols: 96, rows: 9, fontSize: Number(fontSize), isolate: true, timeout: 30000 });
    await expect(term).toHaveTitle(/^widths heading:\d+ regular:\d+ bold:\d+ italic:\d+$/, { timeout: 20000 });
    const { title } = await term.screen();
    const width = Object.fromEntries([...title.matchAll(/(\w+):(\d+)/g)].map((m) => [m[1], Number(m[2])]));
    expect(width.bold).toBeGreaterThan(width.regular * 1.02);
    if (process.platform === "darwin") expect(Math.abs(width.regular - macosWidth)).toBeLessThan(macosWidth * 0.02);
    await term.screenshot({ name: "system-font" });
  });
}
