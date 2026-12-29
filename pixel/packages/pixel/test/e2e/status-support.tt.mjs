import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "status-support");
const OPTIONS = { cols: 80, rows: 24, isolate: true, timeout: 15000 };

for (const renderer of ["kitty", "cells"]) {
  for (const programStatus of [true, false]) {
    test(`the ${renderer} renderer ${programStatus ? "learns" : "never hears"} that the terminal shows program status`, async ({ launch }) => {
      const term = launch(["node", PIXEL, APP], { ...OPTIONS, capabilities: { programStatus }, env: { PIXEL_RENDERER: renderer } });
      await expect(term).toHaveTitle(`supported:${programStatus}`);
      await term.press("ctrl+c");
      await expect(term).toHaveExited({ code: 0 });
    });
  }
}
