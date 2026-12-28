import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "first-frame");
const SHELL = "typed in the shell";

async function start(launch) {
  const term = launch(["/bin/sh", "-c", `echo ${SHELL}; "$@"; echo "exit $?"; sleep 30`, "sh", "node", PIXEL, APP], { cols: 80, rows: 24, timeout: 30000 });
  await expect(term).toHaveTitle("measured");
  await term.waitForGone(SHELL);
  await term.waitForStable();
  return term;
}

test("quitting switches from the app to the shell without a blank frame", async ({ launch }) => {
  const term = await start(launch);
  const { frames } = await term.frames(
    async () => {
      await term.press("ctrl+c");
      await term.waitForText("exit 0");
    },
    { pixels: { cursor: false } },
  );
  const seen = [];
  for (const frame of frames) {
    const pixels = await frame.pixels();
    const app = pixels.at(Math.round(pixels.width / 2), Math.round(pixels.height / 4))[0] === 255;
    seen.push(app ? "app" : frame.text.includes(SHELL) ? "shell" : "blank");
  }
  expect(seen.filter((each) => each === "blank")).toEqual([]);
});

test("an app that is killed still gives the terminal back", async ({ launch }) => {
  const term = await start(launch);
  const app = (await term.processes()).filter((each) => /node/.test(each.name)).at(-1);
  process.kill(app.pid, "SIGKILL");
  await term.waitForText("exit 128");
  expect(await term.text()).toMatch(new RegExp(`^${SHELL}\\s+exit 128`));
});

test("letting go of ctrl+c after the app has quit types nothing into the shell", async ({ launch }) => {
  const term = await start(launch);
  await term.setOutputDelay(200);
  await term.keyDown("ctrl+c");
  await new Promise((resolve) => setTimeout(resolve, 100));
  await term.keyUp("ctrl");
  await term.keyUp("c");
  await term.waitForText("exit 0");
  await term.setOutputDelay(0);
  await term.waitForStable(200);
  expect(await term.text()).toMatch(new RegExp(`^${SHELL}\\s+exit 0\\s*$`));
});
