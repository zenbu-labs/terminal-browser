import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { sandbox } from "./harness.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const SECOND = path.resolve(import.meta.dirname, "pages/second.html");
const TOP_HALF = { x: 0.5, y: 0.3 };

test("browser loads a page, takes input, navigates, and quits cleanly", async ({ launch }) => {
  const box = sandbox();
  const term = box.open(launch, [FIRST]);

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(term, TOP_HALF, "#ff00ff");

    await term.type("hi");
    await expect(term).toHaveTitle(/^typed:hi$/);

    await term.click({ col: 50, row: 25 });
    await expect(term).toHaveTitle(/^clicked$/);
    await waitForColor(term, TOP_HALF, "#00ff00");

    await term.click({ col: 90, row: 5 });
    await expect(term).toHaveTitle(/^second$/);
    await waitForColor(term, TOP_HALF, "#00ffff");

    await term.press("ctrl+[");
    await expect(term).toHaveTitle(/^first$/);

    await term.press("ctrl+l");
    await term.type(SECOND);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^second$/);

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
    const screen = await term.screen();
    expect(screen.altScreen).toBe(false);
    expect(screen.mouseTracking).toBe(false);
  } finally {
    await box.cleanup();
  }
});
