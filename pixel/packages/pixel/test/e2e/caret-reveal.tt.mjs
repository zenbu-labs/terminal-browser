import path from "node:path";
import { expect, test } from "testingterm";
import { Screen, screenSocketPath } from "./screen.mjs";
import { start } from "./terminals.mjs";

const APP = path.resolve(import.meta.dirname, "caret-reveal");
const GHOSTTY = { env: { TERM_PROGRAM: "ghostty", TERM_PROGRAM_VERSION: "1.3.0" } };

test("typing on the last row of an input that fits never reports a scroll", async ({ launch }) => {
  const socket = screenSocketPath();
  const { term } = start(launch, GHOSTTY, { app: APP, env: { PIXEL_SCREEN_SOCKET: socket } });
  const screen = new Screen(socket);
  try {
    await screen.node("Beside the third row");
    let typed = "";
    for (const key of "the third row") {
      typed += key;
      await term.type(key);
      await screen.node(`first row\nsecond row\n${typed}`);
    }
    await term.waitForStable(200);
    await term.screenshot({ name: "typed" });
    expect((await screen.node(/^Scrolls past the end/)).text).toBe("Scrolls past the end: 0");
    await term.press("ctrl+c");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
  }
}, { timeout: 60_000 });
