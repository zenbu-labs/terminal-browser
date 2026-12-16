import { test, expect } from "testingterm";
import { MAC, page, sandbox, until } from "./harness.mjs";

const TIMING = page("timing.html");
const BUTTON = { col: 50, row: 25 };
const CLOSE_TAB_KEY = MAC ? "cmd+w" : "ctrl+w";

async function typeAndClick(term, text, clicks) {
  await term.type(text);
  for (let click = 0; click < clicks; click++) await term.click(BUTTON);
  await expect(term).toHaveTitle(new RegExp(`^typed:${text} clicks:${clicks}$`));
}

test("keys and clicks sent the moment a page's title appears all reach it", async ({ launch }) => {
  const box = sandbox();
  const term = box.open(launch, [TIMING]);
  try {
    await expect(term).toHaveTitle(/^timing$/, { timeout: 60000 });
    await typeAndClick(term, "startup", 1);

    await term.press("ctrl+r");
    await expect(term).toHaveTitle(/^timing$/);
    await typeAndClick(term, "reload", 2);

    for (const round of ["first", "second", "third"]) {
      await term.press("ctrl+t");
      await term.type(TIMING);
      await term.press("Enter");
      await expect(term).toHaveTitle(/^timing$/);
      await typeAndClick(term, `newtab${round}`, 1);

      await term.press(CLOSE_TAB_KEY);
      await expect(term).toHaveTitle(/^typed:reload clicks:2$/);
      await term.click(BUTTON);
      await expect(term).toHaveTitle(/^typed:reload clicks:3$/);
      await term.press("ctrl+r");
      await expect(term).toHaveTitle(/^timing$/);
      await typeAndClick(term, "reload", 2);
    }

    await term.press("ctrl+l");
    await term.type(TIMING);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^timing$/);
    await typeAndClick(term, "addressbar", 3);
  } finally {
    await box.cleanup();
  }
});

test("keys typed while the browser is still starting reach the page in order", async ({ launch }) => {
  const box = sandbox();
  const term = box.open(launch, [TIMING]);
  try {
    // fixme: placeholder copy
    await until(async () => (await term.screen()).altScreen, "the browser to take over the screen", 60000);
    await term.type("startingup");
    await expect(term).toHaveTitle(/^typed:startingup clicks:0$/, { timeout: 60000 });
  } finally {
    await box.cleanup();
  }
});
