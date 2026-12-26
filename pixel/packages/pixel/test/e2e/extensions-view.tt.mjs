import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "./png.mjs";
import { Screen, screenSocketPath } from "./screen.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "extensions-view");
const CHANGED_PAGE = "#00c853";
const POPUP = "#ff9800";
const PANEL = "#2979ff";
const PAUSE_MS = Number(process.env.EXTENSIONS_PAUSE_MS ?? 900);

const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

for (const [where, app] of [["without the browser sandbox", APP], ["with the browser sandbox", path.join(APP, "sandboxed")]]) {
  test(`one web view runs extensions in an app without tabs, ${where}`, async ({ launch }) => {
    const socket = screenSocketPath();
    const term = launch(["node", PIXEL, app], { cols: 110, rows: 32, isolate: true, timeout: 20000, env: { PIXEL_SCREEN_SOCKET: socket } });
    const screen = new Screen(socket);
    const click = async (text) => {
      const node = await screen.settledNode(text);
      await term.click({ x: node.x + node.w / 2, y: node.y + node.h / 2 });
    };
    try {
      await expect(term).toHaveTitle(/^changed by the extension \| popup:closed panel:closed error:none/, { timeout: 30000 });
      await waitForColor(term, { x: 0.5, y: 0.8 }, CHANGED_PAGE);
      await pause();

      await click("Lone 3");
      await waitForColor(term, { x: 0.0205, y: 0.15 }, POPUP);
      await expect(term).toHaveTitle(/tabs:1 create:This app does not support opening or changing tabs from extensions\. \| popup:open/);
      await pause();
      await click("Lone 3");
      await expect(term).toHaveTitle(/popup:closed/);
      await pause();

      await click("Open panel");
      await waitForColor(term, { x: 0.95, y: 0.8 }, PANEL);
      await expect(term).toHaveTitle(/panel:open/);
      await pause();
      await click("Close panel");
      await waitForColor(term, { x: 0.95, y: 0.8 }, CHANGED_PAGE);
      await expect(term).toHaveTitle(/panel:closed error:none/);
      await pause();

      await term.press("ctrl+c");
      await expect(term).toHaveExited({ code: 0 });
    } finally {
      screen.close();
    }
  });
}

test("an extension that is loaded while the web view is open runs at once", async ({ launch }) => {
  const socket = screenSocketPath();
  const term = launch(["node", PIXEL, APP], { cols: 110, rows: 32, isolate: true, timeout: 20000, env: { PIXEL_SCREEN_SOCKET: socket, LOAD_LATER: "1" } });
  const screen = new Screen(socket);
  const click = async (text) => {
    const node = await screen.settledNode(text);
    await term.click({ x: node.x + node.w / 2, y: node.y + node.h / 2 });
  };
  try {
    await expect(term).toHaveTitle(/^plain page \| popup:closed/, { timeout: 30000 });
    await pause();
    await click("Load extension");
    await click("Lone 3");
    await waitForColor(term, { x: 0.0205, y: 0.15 }, POPUP);
    await pause();
    await term.press("ctrl+c");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
  }
});
