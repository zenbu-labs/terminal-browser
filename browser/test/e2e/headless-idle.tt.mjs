import { test, expect } from "testingterm";
import { CLI, page, sandbox, until } from "./harness.mjs";
import { only, openHeadless } from "./headless.mjs";

const PAGE = page("headless.html");
const SECOND = page("second.html");

test("a headless browser nobody uses closes itself", async ({ launch }) => {
  const box = sandbox({ TERMINAL_BROWSER_HEADLESS_IDLE_MS: "1500" });
  try {
    await openHeadless(launch, box, [PAGE]);
    await until(async () => (await box.browsers()).length === 0, "the browser to close");
  } finally {
    await box.cleanup();
  }
});

test("using a headless browser or showing it keeps it from closing itself", async ({ launch }) => {
  const idle = 8000;
  const box = sandbox({ TERMINAL_BROWSER_HEADLESS_IDLE_MS: String(idle) });
  try {
    const { key } = await openHeadless(launch, box, [PAGE]);
    const opened = Date.now();
    while (Date.now() - opened < idle + 1000) {
      await box.cli(["new-tab", "--browser", key, SECOND]);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    const term = box.run(launch, ["node", CLI, "attach", key]);
    await expect(term).toHaveTitle(/^second$/, { timeout: 30000 });
    await new Promise((resolve) => setTimeout(resolve, idle + 1000));
    expect((await only(box)).attached).toBe(true);
    await term.press("ctrl+q");
    await until(async () => (await box.browsers()).length === 0, "the browser to close once it is left alone");
  } finally {
    await box.cleanup();
  }
});
