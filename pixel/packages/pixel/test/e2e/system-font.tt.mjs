import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "system-font");
const WIDTHS = /^widths heading:\d+ regular:\d+ bold:\d+ italic:\d+$/;
const MACOS_REGULAR_WIDTH = { 10: 737, 11: 800, 14: 982, 18: 1217, 24: 1544 };

for (const [points, macosWidth] of Object.entries(MACOS_REGULAR_WIDTH)) {
  test(`system-ui text draws a heading, body, bold and italic line at ${points}pt`, async ({ launch }) => {
    const term = launch(["node", PIXEL, APP], { cols: 120, rows: 14, env: { PIXEL_DISPLAY_SCALE: "2", TEXT_PX: String(points * 2) }, isolate: true, timeout: 30000 });
    await expect(term).toHaveTitle(WIDTHS, { timeout: 20000 });
    const { title } = await term.screen();
    const width = Object.fromEntries([...title.matchAll(/(\w+):(\d+)/g)].map((m) => [m[1], Number(m[2])]));
    expect(width.bold).toBeGreaterThan(width.regular * 1.02);
    if (process.platform === "darwin") expect(Math.abs(width.regular - macosWidth)).toBeLessThan(macosWidth * 0.003);
    await term.screenshot({ name: "system-font" });
  });
}

test("system-ui text measures the same after zooming to a size as when launched at it", async ({ launch }) => {
  const options = { cols: 96, rows: 9, env: { PIXEL_DISPLAY_SCALE: "2" }, isolate: true, timeout: 30000 };
  const fresh = launch(["node", PIXEL, APP], { ...options, fontSize: 14 });
  const zoomed = launch(["node", PIXEL, APP], { ...options, fontSize: 9 });
  await expect(fresh).toHaveTitle(WIDTHS, { timeout: 20000 });
  await expect(zoomed).toHaveTitle(WIDTHS, { timeout: 20000 });
  const { title } = await fresh.screen();
  await expect(zoomed).not.toHaveTitle(title);
  await zoomed.setFontSize(14);
  await expect(zoomed).toHaveTitle(title, { timeout: 5000 });
});

test("over ssh, system-ui text takes the scale that fits the terminal's text", async ({ launch }) => {
  const options = { cols: 96, rows: 9, isolate: true, timeout: 30000 };
  const title = async (fontSize, env) => {
    const term = launch(["node", PIXEL, APP], { ...options, fontSize, env });
    await expect(term).toHaveTitle(WIDTHS, { timeout: 20000 });
    return (await term.screen()).title;
  };
  const ssh = { SSH_CONNECTION: "10.0.0.1 1 10.0.0.2 22" };
  expect(await title(14, ssh)).toBe(await title(14, { PIXEL_DISPLAY_SCALE: "2" }));
  expect(await title(7, ssh)).toBe(await title(7, { PIXEL_DISPLAY_SCALE: "1" }));
});
