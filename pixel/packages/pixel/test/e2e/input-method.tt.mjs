import path from "node:path";
import { expect, test } from "testingterm";
import { Screen, screenSocketPath } from "./screen.mjs";
import { start } from "./terminals.mjs";

const APP = path.resolve(import.meta.dirname, "input-method");
const GHOSTTY = { env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.3.0" } };

test("a word being composed is shown at the caret and enter does not submit it", async ({ launch }) => {
  const socket = screenSocketPath();
  const { term } = start(launch, GHOSTTY, { app: APP, env: { PIXEL_SCREEN_SOCKET: socket } });
  const screen = new Screen(socket);
  try {
    await screen.node("Sent: 0");
    await term.type("hello ");
    const input = await screen.node(/^hello/);
    await term.waitForStable(200);
    const { cellWidth, cellHeight } = await term.info();
    for (const word of ["s", "せ", "せk", "せか", "せかい"]) {
      await term.compose(word);
      await term.waitForStable(150);
    }
    await term.screenshot({ name: "composing" });
    const { composition } = await term.screen();
    expect(composition.text).toBe("せかい");
    expect(composition.col).toBe(Math.round(input.x / cellWidth) + 6);
    expect(composition.row).toBe(Math.floor((input.y + input.h / 2) / cellHeight));
    await term.press("Enter");
    await term.waitForStable(300);
    expect((await screen.node(/^Sent:/)).text).toBe("Sent: 0");
    await term.compose("世界");
    await term.waitForStable(300);
    await term.type("世界");
    await screen.node("hello 世界");
    await term.waitForStable(300);
    await term.press("Enter");
    await screen.node("Sent: 1");
    await term.waitForStable(300);
    await term.screenshot({ name: "sent" });
    await term.press("ctrl+c");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
  }
}, { timeout: 60_000 });
