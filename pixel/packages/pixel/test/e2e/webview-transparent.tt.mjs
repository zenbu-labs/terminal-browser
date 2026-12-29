import path from "node:path";
import { expect, test } from "testingterm";
import { readPng } from "./png.mjs";
import { start } from "./terminals.mjs";

const APP = path.resolve(import.meta.dirname, "webview-transparent");
const PATCHED = { env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.3.0" } };
const MOVES = 4;

// fixme: placeholder copy
test("a transparent page that moves inside an opaque box leaves nothing behind", async ({ launch }) => {
  const { term } = start(launch, PATCHED, { app: APP });
  const { padding } = await term.info();
  const bar = (step) => ({ x: padding + 20 + 70, y: padding + 20 + 50 + step * 30 });
  await expect(term).toHaveTitle(/step:0/, { timeout: 30000 });
  await expect(term).toHaveColorAt(bar(0), "#ff0000", { timeout: 30000 });
  for (let step = 1; step <= MOVES; step++) {
    await term.press("n");
    await expect(term).toHaveTitle(new RegExp(`step:${step}`));
    await expect(term).toHaveColorAt(bar(step), "#ff0000");
    const shot = readPng((await term.screenshot({ name: `after-move-${step}` })).path);
    expect(shot.hexAt(bar(step - 1).x, bar(step - 1).y)).toBe("#ffffff");
  }
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
