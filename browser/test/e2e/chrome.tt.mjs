import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor, waitForColorGone } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { sandbox } from "./harness.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const SECOND = path.resolve(import.meta.dirname, "pages/second.html");
const MAGENTA = "#ff00ff";
const PAGE = { x: 0.5, y: 0.3 };
const NEW_TAB_CARD = { x: 0.5, y: 0.14 };
const PAGE_MENU_BUTTON = { col: 98, row: 0 };
const MAC = process.platform === "darwin";
const PALETTE_KEY = MAC ? "cmd+p" : "ctrl+k";
const CLOSE_TAB_KEY = MAC ? "cmd+w" : "ctrl+w";

function startOf(full, length = 3) {
  return (drawn) => drawn.nodes.find((node) => node.text.length >= length && full.startsWith(node.text.replace(/…$/, "")));
}

test("browser chrome shows the address, tabs, new tab card, palette, page menu and settings", async ({ launch }) => {
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const { padding } = await term.info();
  const clickNode = (node) => term.click({ x: padding + node.x + node.w / 2, y: padding + node.y + node.h / 2 });

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(term, PAGE, MAGENTA);
    // fixme: placeholder copy
    await screen.until(startOf(FIRST, 20), "the page's path in the address bar");

    await term.press("ctrl+t");
    await waitForColorGone(term, NEW_TAB_CARD, MAGENTA);
    await term.press("Escape");
    await waitForColor(term, NEW_TAB_CARD, MAGENTA);

    await term.press("ctrl+t");
    await term.type(SECOND);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^second$/);
    // fixme: placeholder copy
    await screen.until(startOf("first"), "the first tab's title in the tab strip");
    await term.press(CLOSE_TAB_KEY);
    await expect(term).toHaveTitle(/^first$/);
    // fixme: placeholder copy
    await screen.until((drawn) => !startOf("first")(drawn) && drawn, "only one tab");

    await term.press(PALETTE_KEY);
    await screen.node("Record page");
    await screen.node("ctrl+shift+r");
    await term.press("Escape");
    await screen.waitForGone("Record page");

    await term.click(PAGE_MENU_BUTTON);
    await screen.node("Record");
    await clickNode(await screen.node("Settings"));
    await screen.waitForText("Search engine");
    await term.press("Escape");
    await screen.waitForGone("Search engine");

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});
