import path from "node:path";
import { test, expect } from "testingterm";
import { waitForPixels } from "./png.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "encode");

const box = (title, name) => {
  const [x, y, w, h] = new RegExp(`\\b${name}:(\\d+),(\\d+),(\\d+),(\\d+)`).exec(title).slice(1).map(Number);
  return { x, y, w, h };
};

test("encodeRecording burns markup into a pasted image and into the right frame of a pasted video", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 30000 });

  await expect(term).toHaveTitle(/image:(ok|error.*) video:(ok|error.*) at:\d/, { timeout: 20000 });
  const { title } = await term.screen();
  expect(title).not.toMatch(/error/);
  expect(title).toMatch(/image:ok video:ok/);

  const { padding } = await term.info();
  const at = (rect, fy) => ({ x: padding + rect.x + rect.w * 0.5, y: padding + rect.y + rect.h * fy });
  const image = box(title, "at");
  const frame = box(title, "vat");
  await waitForPixels(term, [
    // the right half of the quadrants: green over white, with the magenta stroke across the middle
    { ...at(image, 0.2), color: "#00ff00", tolerance: 8 },
    { ...at(image, 0.5), color: "#ff00ff", tolerance: 8 },
    { ...at(image, 0.85), color: "#ffffff", tolerance: 8 },
    // 700 ms into the clip is cyan, with only the stroke that is on screen from 600 to 800 ms
    { ...at(frame, 0.25), color: "#00ffff", tolerance: 24 },
    { ...at(frame, 0.75), color: "#ff00ff", tolerance: 8 },
  ]);
  await term.screenshot({ name: "encoded" });

  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
