import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "testingterm";
import { waitForColor, waitForColorGone } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { sandbox } from "./harness.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const MAGENTA = "#ff00ff";
const PAGE = { x: 0.5, y: 0.3 };
const DELETE_ALL = "\x1b_Ga=d,d=A,q=2\x1b\\";

function writeFromOutside(pid, text) {
  const tty = execFileSync("ps", ["-o", "tty=", "-p", String(pid)], { encoding: "utf8" }).trim();
  fs.writeFileSync(`/dev/${tty}`, text);
}

test("a page whose images the terminal dropped is drawn again when the terminal gets focus", async ({ launch }) => {
  const box = sandbox();
  try {
    const term = box.open(launch, [FIRST]);
    await waitForColor(term, PAGE, MAGENTA);
    writeFromOutside((await term.info()).programPid, DELETE_ALL);
    await waitForColorGone(term, PAGE, MAGENTA);
    await term.focus(false);
    await term.focus(true);
    await waitForColor(term, PAGE, MAGENTA);
  } finally {
    await box.cleanup();
  }
});
