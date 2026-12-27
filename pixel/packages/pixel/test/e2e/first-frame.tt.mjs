import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "first-frame");
const SHELL = "typed in the shell";

test("the shell stays on screen until the app has drawn its first complete frame", async ({ launch }) => {
  const go = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pixel-first-frame-")), "go");
  const script = `echo ${SHELL}; while [ ! -e "$0" ]; do sleep 0.02; done; "$@"; echo after; sleep 30`;
  const term = launch(["/bin/sh", "-c", script, go, "node", PIXEL, APP], { cols: 80, rows: 24, timeout: 30000 });
  await term.waitForText(SHELL);
  const { frames } = await term.frames(
    async () => {
      fs.writeFileSync(go, "");
      await expect(term).toHaveTitle("measured");
      await term.waitForGone(SHELL);
      await term.waitForStable();
    },
    { pixels: { cursor: false } },
  );
  const seen = [];
  for (const frame of frames) {
    if (frame.text.includes(SHELL)) continue;
    const pixels = await frame.pixels();
    const x = Math.round(pixels.width / 2);
    seen.push([0.25, 0.75].map((y) => pixels.at(x, Math.round(pixels.height * y)).slice(0, 3).join(",")).join(" "));
  }
  expect([...new Set(seen)]).toEqual(["255,0,0 0,0,255"]);
  await term.press("ctrl+c");
  await term.waitForText("after");
  expect(await term.text()).toMatch(new RegExp(`^${SHELL}\\s+after`));
});

test("an app that quits before its first frame leaves the shell's images alone", async ({ launch }) => {
  const image = "\\033_Ga=T,f=32,s=1,v=1,c=10,r=5,q=2;/wAA/w==\\033\\\\";
  const script = `printf '${image}'; printf '\\n\\n'; "$@"; echo after; sleep 30`;
  const term = launch(["/bin/sh", "-c", script, "sh", "node", PIXEL, APP, "--", "--quit"], { cols: 80, rows: 24, timeout: 30000 });
  await term.waitForText("after");
  await term.waitForStable();
  const { padding, cellWidth, cellHeight } = await term.info();
  const pixels = await term.pixels({ cursor: false });
  expect(pixels.at(Math.round(padding + cellWidth * 5), Math.round(padding + cellHeight * 2)).slice(0, 3)).toEqual([255, 0, 0]);
});
