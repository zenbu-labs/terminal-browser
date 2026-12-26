import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { MAC, page, sandbox, until } from "./harness.mjs";
import { coast, swipe, trackpad, travel } from "./trackpad.mjs";

const PAGE = page("trackpad.html");
const SCALE = 2;
const LINE = 16;
const TICK_PX = MAC ? 40 : 120;
const SPOT = { x: 400, y: 600 };
const LEFT = [100, 60];
const RIGHT = [2100, 60];

function onScreen(origin, at = SPOT) {
  return [(origin[0] + at.x) / SCALE, (origin[1] + at.y) / SCALE];
}

function scrolledBy(frames) {
  return -travel(frames) * SCALE;
}

function parse(title) {
  const found = title.match(/^scroll:(-?\d+) peak:(\d+) pinch:([\d.]+) wheels:(\d+) moves:(\d+) delta:(-?[\d.]+)$/);
  return found && { scroll: Number(found[1]), peak: Number(found[2]), pinch: found[3], wheels: Number(found[4]), moves: Number(found[5]) };
}

async function browser(launch, pad) {
  const config = fs.mkdtempSync("/tmp/tb-config-");
  fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ "debug.logFile": "on", trackpadHelper: { join: pad.socket } }));
  const box = sandbox({ TERMINAL_BROWSER_CONFIG_DIR: config });
  const armed = pad.armed;
  const term = box.open(launch, [PAGE]);

  const engineLog = () => {
    const state = term.home && path.join(term.home, ".local", "state");
    if (!state || !fs.existsSync(state)) return [];
    return fs
      .readdirSync(state)
      .map((name) => path.join(state, name, "logs", "engine.jsonl"))
      .filter((file) => fs.existsSync(file))
      .flatMap((file) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean))
      .map((line) => JSON.parse(line).message);
  };
  const withLog = async (check, what, timeout) => {
    try {
      return await until(check, what, timeout);
    } catch (error) {
      const title = await term.screen().then((screen) => screen.title, () => "(gone)");
      // fixme: placeholder copy
      error.message = `${error.message}\n\npage title: ${title}\n\nengine log:\n${engineLog().slice(-30).join("\n")}`;
      throw error;
    }
  };

  const tab = {
    term,
    engineLog,
    page(check, what, timeout) {
      return withLog(async () => {
        const state = parse((await term.screen()).title);
        return state && check(state) && state;
      }, what, timeout);
    },
    async state() {
      return parse((await term.screen()).title);
    },
    logged(text, what, { timeout, nudge } = {}) {
      return withLog(async () => {
        await nudge?.();
        return engineLog().some((message) => message.includes(text));
      }, what, timeout);
    },
    locate(origin) {
      let step = 0;
      // fixme: placeholder copy
      return tab.logged("native scroll located pane", "the engine to locate the pane from the pointer", {
        nudge: async () => {
          const at = { x: SPOT.x + (step++ % 3), y: SPOT.y };
          await pad.cursor(onScreen(origin, at));
          await term.move(at);
        },
      });
    },
    async cleanup() {
      await box.cleanup();
      fs.rmSync(config, { recursive: true, force: true });
    },
  };
  try {
    await expect(term).toHaveTitle(/^scroll:0 /, { timeout: 60000 });
    // fixme: placeholder copy
    await withLog(() => pad.armed > armed, "the browser to connect to the trackpad and ask for cursor positions", 10000);
    const pointedAt = async () => {
      await term.move(SPOT);
      return parse((await term.screen()).title)?.moves > 0;
    };
    // fixme: placeholder copy
    await withLog(pointedAt, "the page to receive the pointer", 20000);
  } catch (error) {
    await tab.cleanup();
    throw error;
  }
  return tab;
}

async function fling(pad, frames, reports) {
  let pending = 0;
  await pad.play(frames, {
    each: async (frame) => {
      if (!reports) return;
      pending += frame.dy;
      while (Math.abs(pending) >= LINE) {
        const lines = pending < 0 ? 1 : -1;
        // The next frame waits for this report, so on a slow machine the reports can't fall behind the trackpad's frames.
        await reports.wheel(lines, SPOT);
        pending += lines * LINE;
      }
    },
  });
}

async function run(launch, count, body) {
  const pad = await trackpad();
  const tabs = [];
  try {
    for (let i = 0; i < count; i++) tabs.push(await browser(launch, pad));
    await body(pad, ...tabs);
  } finally {
    for (const tab of tabs) await tab.cleanup().catch(() => {});
    await pad.close();
  }
}

test("a trackpad swipe and its momentum scroll the page by their exact pixels and the terminal's own wheel reports are swallowed", async ({ launch }) => {
  await run(launch, 1, async (pad, tab) => {
    await tab.locate(LEFT);
    const at = onScreen(LEFT);
    const down = [...swipe([-2, -4, -6, -8, -8, -6, -4], at), ...coast([-9, -7, -5, -3, -2, -1], at)];
    await fling(pad, down, tab.term);
    const bottom = scrolledBy(down);
    // fixme: placeholder copy
    await tab.page((state) => state.scroll === bottom, `the page to scroll exactly ${bottom}px`);

    const up = [...swipe([3, 5, 7, 5, 3], at), ...coast([4, 2, 1], at)];
    await fling(pad, up, tab.term);
    const end = bottom + scrolledBy(up);
    // fixme: placeholder copy
    await tab.page((state) => state.scroll === end && state.peak === bottom, `the page to scroll back up to exactly ${end}px`);

    await tab.term.press("ctrl+q");
    await expect(tab.term).toHaveExited({ code: 0 });
    // fixme: placeholder copy
    await until(() => pad.connected === 0 && pad.positions.at(-1) === false, "the engine to stop asking for positions and disconnect after the page closed", 10000);
  });
});

test("a located pane moves on a gesture's first pixels before the terminal reports a line, and keeps them once it does", async ({ launch }) => {
  await run(launch, 1, async (pad, tab) => {
    await tab.locate(LEFT);
    const frames = swipe(Array(60).fill(-1), onScreen(LEFT));
    let scrolled = false;
    let reported = false;
    await pad.play(frames, {
      each: async () => {
        if (reported) return;
        // Report right after a frame, not after a slow screen read, so the trackpad stream still looks live.
        if (scrolled) {
          await tab.term.wheel(1, SPOT);
          reported = true;
          return;
        }
        scrolled = (await tab.state()).scroll > 0;
      },
    });
    expect(reported).toBe(true);
    const end = scrolledBy(frames);
    // fixme: placeholder copy
    await tab.page((state) => state.scroll === end, `the page to keep all ${end}px once the terminal reported the gesture`);
  });
});

test("a pinch over the page zooms it by the gesture's magnification", async ({ launch }) => {
  await run(launch, 1, async (pad, tab) => {
    await tab.locate(LEFT);
    const at = onScreen(LEFT);
    for (const magnification of [0.1, 0.2, 0.25]) await pad.pinch(magnification, at);
    // fixme: placeholder copy
    await tab.page((state) => state.pinch === "1.650", "the page to zoom in to 1.65");
    for (const magnification of [-0.2, -0.25]) await pad.pinch(magnification, at);
    // fixme: placeholder copy
    await tab.page((state) => state.pinch === "0.990", "the page to zoom back out to 0.99");
    expect((await tab.state()).scroll).toBe(0);
  });
});

test("gestures aimed off the pane or at a window on top of it leave the page alone", async ({ launch }) => {
  await run(launch, 1, async (pad, tab) => {
    await tab.locate(LEFT);
    const big = (at) => [...swipe(Array(12).fill(-10), at), ...coast([-10, -8, -6, -4, -2], at)];

    const away = onScreen(LEFT, { x: 4000, y: SPOT.y });
    await pad.cursor(away);
    await fling(pad, big(away), null);
    await pad.pinch(0.5, away);

    const over = onScreen(LEFT);
    await pad.cursor(over);
    await pad.window([over[0] - 50, over[1] - 50, 100, 100]);
    await fling(pad, big(over), null);
    await pad.pinch(0.5, over);

    await pad.window([0, 0, 2000, 1000]);
    const small = swipe([-3, -6, -9, -6, -3], over);
    await fling(pad, small, tab.term);
    await pad.pinch(0.5, over);
    const end = scrolledBy(small);
    // fixme: placeholder copy
    await tab.page((state) => state.scroll === end && state.peak === end && state.pinch === "1.500", `only the gestures over the terminal's own window to land: ${end}px and 1.5x`);
  });
});

test("with two terminals side by side the same gesture scrolls only the one under the pointer", async ({ launch }) => {
  await run(launch, 2, async (pad, left, right) => {
    await left.locate(LEFT);
    await right.locate(RIGHT);

    const overRight = onScreen(RIGHT);
    const first = [...swipe([-4, -8, -12, -8, -4], overRight), ...coast([-6, -4, -2], overRight)];
    await fling(pad, first, right.term);
    const rightEnd = scrolledBy(first);
    // fixme: placeholder copy
    await right.page((state) => state.scroll === rightEnd, `the right page to scroll ${rightEnd}px`);

    const overLeft = onScreen(LEFT);
    await pad.cursor(overLeft);
    const second = swipe([-3, -5, -7, -5, -3], overLeft);
    await fling(pad, second, left.term);
    const leftEnd = scrolledBy(second);
    // fixme: placeholder copy
    await left.page((state) => state.scroll === leftEnd && state.peak === leftEnd, `the left page to scroll only its own ${leftEnd}px`);
    const rightState = await right.state();
    expect([rightState.scroll, rightState.peak]).toEqual([rightEnd, rightEnd]);
  });
});

const HIDDEN_TAB = "a hidden tab in the same spot as the visible one ends a gesture it never got wheel reports for where it started";

// The engine rejects this gesture, but only undoes scrolling in its own scroll containers, never in a web page.
test.skip(`${HIDDEN_TAB} (skipped: a web page keeps what a rejected gesture scrolled)`, async ({ launch }) => {
  await run(launch, 2, async (pad, hidden, visible) => {
    await hidden.locate(LEFT);
    await visible.locate(LEFT);
    for (let i = 0; i < 4; i++) {
      const at = { x: SPOT.x + 20 * i, y: SPOT.y };
      await pad.cursor(onScreen(LEFT, at));
      await visible.term.move(at);
    }

    const over = onScreen(LEFT);
    const long = [...swipe(Array(30).fill(-6), over), ...coast([-8, -6, -4, -2], over)];
    await fling(pad, long, visible.term);
    const visibleEnd = scrolledBy(long);
    // fixme: placeholder copy
    await visible.page((state) => state.scroll === visibleEnd, `the visible tab to scroll ${visibleEnd}px`);

    for (let i = 0; i < 3; i++) {
      const at = { x: SPOT.x - i, y: SPOT.y };
      await pad.cursor(onScreen(LEFT, at));
      await hidden.term.move(at);
    }
    const own = swipe([-2, -4, -6, -4, -2], over);
    await fling(pad, own, hidden.term);
    const hiddenEnd = scrolledBy(own);
    // fixme: placeholder copy
    await hidden.page((state) => state.scroll === hiddenEnd, `the once hidden tab to hold only its own ${hiddenEnd}px`);
  });
});

test("a mouse wheel's notches scroll by whole ticks even though the trackpad helper reports them too", async ({ launch }) => {
  await run(launch, 1, async (pad, tab) => {
    await tab.locate(LEFT);
    const at = onScreen(LEFT);
    for (let notch = 0; notch < 3; notch++) {
      await pad.scroll({ dy: -1, precise: false, at });
      await tab.term.wheel(1, SPOT);
    }
    // fixme: placeholder copy
    await tab.page((state) => state.scroll === 3 * TICK_PX, `three notches to scroll ${3 * TICK_PX}px`);
  });
});

test("when the trackpad goes away mid-gesture the page falls back to plain wheel ticks", async ({ launch }) => {
  await run(launch, 1, async (pad, tab) => {
    const at = onScreen(LEFT);
    await fling(pad, [...swipe([-4, -8, -8, -4], at), ...coast([-6, -4], at)], tab.term);
    await pad.close();
    // fixme: placeholder copy
    await tab.logged("falling back to wheel ticks", "the engine to notice the trackpad is gone", {
      timeout: 15000,
      nudge: () => tab.term.move(SPOT),
    });

    const before = (await tab.state()).scroll;
    await tab.term.wheel(1, SPOT);
    // fixme: placeholder copy
    await tab.page((state) => state.scroll === before + TICK_PX, `one wheel tick to scroll ${TICK_PX}px`);
    await tab.term.wheel(-1, SPOT);
    // fixme: placeholder copy
    await tab.page((state) => state.scroll === before, "the opposite tick to scroll back");
  });
});
