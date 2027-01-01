import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColorInColumn } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { MAC, page, sandbox, until, withClipboard } from "./harness.mjs";

const LONG = page("long.html");
const PAGE = { x: 0.5, y: 0.6 };
const FIND_KEY = "ctrl+f";
const DEVTOOLS_KEY = MAC ? "cmd+shift+i" : "ctrl+shift+i";

function viewport(term, check, what) {
  return until(async () => {
    const found = (await term.screen()).title.match(/size:(\d+)x(\d+)$/);
    const size = found && { width: Number(found[1]), height: Number(found[2]) };
    return size && check(size) && size;
  }, what);
}

test("a person pastes, finds, scrolls, zooms, opens devtools and reloads a page", async ({ launch }) => {
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const screen = new Screen(screenSocket);
  try {
    const term = box.open(launch, [LONG], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
    await expect(term).toHaveTitle(/^(loaded|resized) loads:1 /, { timeout: 60000 });
    // fixme: placeholder copy
    const start = await viewport(term, () => true, "the page to report its size");
    const same = (size) => size.width === start.width && size.height === start.height;

    await withClipboard(async () => {
      await term.paste("pasted text");
      await expect(term).toHaveTitle(/^input:pasted text$/);
    });

    await term.wheel(10, { col: 50, row: 15 });
    await expect(term).toHaveTitle(/^scroll:[1-9]\d* /);
    await waitForColorInColumn(term, PAGE.x, "#00ffff");

    await term.press(FIND_KEY);
    await term.type("needle");
    await screen.waitForText("1/3");
    await term.press("Enter");
    await screen.waitForText("2/3");
    await term.click({ col: 50, row: 18 });
    await term.press(FIND_KEY);
    await term.type(" wo");
    await screen.waitForText("needle wo");
    await term.press("Left");
    await term.press("Left");
    await term.press(FIND_KEY);
    await term.type("t");
    await screen.waitForText("needle two");
    await screen.waitForText("1/1");
    await term.press("Escape");
    await screen.waitForGone("1/1");

    await term.press("ctrl+=");
    // fixme: placeholder copy
    await viewport(term, (size) => size.width < start.width, "a narrower page after zooming in");
    await term.press("ctrl+0");
    // fixme: placeholder copy
    await viewport(term, same, "the original size after resetting zoom");
    await term.press("ctrl+-");
    // fixme: placeholder copy
    await viewport(term, (size) => size.width > start.width, "a wider page after zooming out");
    await term.press("ctrl+0");
    // fixme: placeholder copy
    await viewport(term, same, "the original size after resetting zoom");

    await term.press(DEVTOOLS_KEY);
    // fixme: placeholder copy
    await viewport(term, (size) => size.width === start.width && size.height < start.height, "a shorter page with devtools docked below");
    await term.press(DEVTOOLS_KEY);
    // fixme: placeholder copy
    await viewport(term, same, "the original size after closing devtools");

    await term.press("ctrl+r");
    await expect(term).toHaveTitle(/ loads:2 /);

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    await box.cleanup();
  }
});
