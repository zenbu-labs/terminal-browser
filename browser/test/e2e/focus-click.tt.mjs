import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { page, sandbox } from "./harness.mjs";

const PAGE = page("focus-click.html");
const BUTTON = { col: 50, row: 15 };

function openWithSettings(launch, settings) {
  const box = sandbox();
  const configDir = path.join(box.dir, "config");
  fs.mkdirSync(configDir);
  fs.writeFileSync(path.join(configDir, "settings.json"), JSON.stringify(settings));
  box.env.TERMINAL_BROWSER_CONFIG_DIR = configDir;
  return { box, term: box.open(launch, [PAGE]) };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function returnToPane(term) {
  await term.focus(false);
  await term.move(BUTTON);
  await sleep(300);
  await term.move({ col: BUTTON.col + 1, row: BUTTON.row });
  await term.focus(true);
}

test("by default, coming back to the pane after moving the mouse over it clicks where the pointer is", async ({ launch }) => {
  const { box, term } = openWithSettings(launch, {});
  try {
    await expect(term).toHaveTitle(/^clicks:0$/, { timeout: 60000 });
    await returnToPane(term);
    await expect(term).toHaveTitle(/^clicks:1$/);
  } finally {
    await box.cleanup();
  }
});

test("with click on focus off, coming back to the pane does not click", async ({ launch }) => {
  const { box, term } = openWithSettings(launch, { "mouse.focusClick": "off" });
  try {
    await expect(term).toHaveTitle(/^clicks:0$/, { timeout: 60000 });
    await returnToPane(term);
    await sleep(1000);
    await expect(term).toHaveTitle(/^clicks:0$/);

    await term.click(BUTTON);
    await expect(term).toHaveTitle(/^clicks:1$/);
  } finally {
    await box.cleanup();
  }
});

test("focus that arrives as the pointer enters the pane, like focus follows mouse, does not click", async ({ launch }) => {
  const { box, term } = openWithSettings(launch, {});
  try {
    await expect(term).toHaveTitle(/^clicks:0$/, { timeout: 60000 });
    await term.focus(false);
    await term.move(BUTTON);
    await term.focus(true);
    await sleep(1000);
    await expect(term).toHaveTitle(/^clicks:0$/);
  } finally {
    await box.cleanup();
  }
});
