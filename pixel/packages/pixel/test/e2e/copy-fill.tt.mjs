import path from "node:path";
import { expect, test } from "testingterm";
import { readPng } from "./png.mjs";
import { start } from "./terminals.mjs";

const APP = path.resolve(import.meta.dirname, "copy-fill");
const PATCHED = { env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.3.0" } };
const MOVES = 4;

// fixme: placeholder copy
test("a box that moves inside a see-through copy fill leaves nothing behind", async ({ launch }) => {
  const { term } = start(launch, PATCHED, { app: APP });
  const { padding } = await term.info();
  const marker = (at) => ({ x: padding + 40 + at * 120 + 30, y: padding + 60 });
  await expect(term).toHaveTitle(/marker:0/);
  await expect(term).toHaveColorAt(marker(0), "#ffffff");
  for (let at = 1; at <= MOVES; at++) {
    await term.press("n");
    await expect(term).toHaveTitle(new RegExp(`marker:${at}`));
    await expect(term).toHaveColorAt(marker(at), "#ffffff");
  }
  const shot = readPng((await term.screenshot({ name: "after-moves" })).path);
  const empty = shot.hexAt(marker(MOVES + 1).x, marker(MOVES + 1).y);
  const left = Array.from({ length: MOVES }, (_, at) => shot.hexAt(marker(at).x, marker(at).y));
  expect(left).toEqual(left.map(() => empty));
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});
