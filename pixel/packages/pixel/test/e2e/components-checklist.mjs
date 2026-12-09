import fs from "node:fs";
import path from "node:path";
import { expect } from "testingterm";
import { waitForPixels } from "./png.mjs";
import { Screen, screenSocketPath } from "./screen.mjs";
import { ENVIRONMENTS, installed, start } from "./terminals.mjs";

const APP = path.resolve(import.meta.dirname, "components");
const BACKGROUND = "#101820";
const SCREEN_KEYS = { text: "F1", boxes: "F2", scroll: "F3", media: "F4" };
const FIRST_PAGE_UNDER_LOAD_MS = 60000;
const IGNORE_THIS_MACS_TRACKPAD = { NATIVE_SCROLL_HELPER: path.join(APP, "no-trackpad-helper") };

// fixme: placeholder copy
const NO_MOUSE = "the terminal reports no mouse";
// fixme: placeholder copy
const CELLS_DRAW_SQUARE = "the cells renderer fills whole cells, so corners stay square";
// fixme: placeholder copy
const NO_SUPER_KEY = "cmd+a only reaches the app through the kitty keyboard protocol";
// fixme: placeholder copy
const NO_CLIPBOARD_READ = "testingterm can't read what the app copies over OSC 52";

const LIVE_VIEW = "live view";

const needsMouse = (row) => (row.mouse === false ? NO_MOUSE : null);

function near(actual, wanted, slack) {
  return Math.abs(actual - wanted) <= slack;
}

function assert(holds, what) {
  if (!holds) throw new Error(what);
}

const size = (node) => `${JSON.stringify(node.text)} at ${node.x},${node.y} size ${node.w}x${node.h}`;

const CHECKS = [
  {
    component: "Text",
    name: "wraps a long line inside its box",
    screen: "text",
    async run({ screen, term, cells }) {
      const line = (await screen.node("first input")).h;
      const wrapped = await screen.node(/^alpha bravo/);
      // fixme: placeholder copy
      assert(wrapped.h >= 3 * line, `expected the wrapped text to take 3 lines of ${line}px, got ${size(wrapped)}`);
      if (cells) {
        const lines = (await term.screen()).lines;
        // fixme: placeholder copy
        assert(lines.some((text) => text.includes("alpha bravo") && !text.includes("india")), "expected the terminal to show \"alpha bravo\" on its own row");
        // fixme: placeholder copy
        assert(lines.some((text) => text.trim().startsWith("india")), "expected the terminal to show \"india\" at the start of a row");
      }
    },
  },
  {
    component: "Text",
    name: "cuts a line too wide for its box with an ellipsis",
    screen: "text",
    async run({ screen, term, cells }) {
      const cut = await screen.node(/^cut-start/);
      // fixme: placeholder copy
      assert(cut.w <= 160, `expected the cut text to stay inside its 160px box, got ${size(cut)}`);
      if (cells) {
        await expect(term).toHaveText(/cut-start this[^\n]*…/);
        await expect(term).not.toHaveText("cut-end");
      }
    },
  },
  {
    component: "Input",
    name: "takes typed text and reports it through onChange",
    screen: "text",
    async run({ screen, term }) {
      await term.type("hello");
      await screen.node("a:hello");
      await screen.node("source:type");
      await screen.node("hello");
    },
  },
  {
    component: "Input",
    name: "moves the cursor and deletes with backspace",
    screen: "text",
    async run({ screen, term }) {
      await term.press(["Left", "Left"]);
      await screen.node("caret:3");
      await term.press("Backspace");
      await screen.node("a:helo");
      await term.press("Home");
      await screen.node("caret:0");
      await term.press("End");
      await screen.node("caret:4");
    },
  },
  {
    component: "Input",
    name: "replaces text selected with shift+home",
    screen: "text",
    async run({ screen, term }) {
      await term.press("shift+Home");
      await term.type("abc");
      await screen.node("a:abc");
    },
  },
  {
    component: "Input",
    name: "leaves keys the app handles to the app",
    screen: "text",
    async run({ screen, term }) {
      await term.press("ctrl+g");
      await screen.node("appkeys:1");
      await term.type("d");
      await screen.node("a:abcd");
    },
  },
  {
    component: "Input",
    name: "moves focus to the other input with tab and back with shift+tab",
    screen: "text",
    async run({ screen, term }) {
      await term.press("Tab");
      await term.type("xy");
      await screen.node("b:xy");
      await term.press("shift+Tab");
      await term.type("e");
      await screen.node("a:abcde");
      await screen.node("b:xy");
    },
  },
  {
    component: "Input",
    name: "takes a bracketed paste",
    screen: "text",
    async run({ screen, term }) {
      await term.press("Tab");
      await term.paste(" pasted text");
      await screen.node("b:xy pasted text");
      await screen.node("source:paste");
    },
  },
  {
    component: "Input",
    name: "selects all with cmd+a",
    screen: "text",
    skip: (row) => (row.kittyKeyboard === false ? NO_SUPER_KEY : null),
    async run({ screen, term }) {
      await term.press("cmd+a");
      await term.type("Z");
      await screen.node("b:Z");
    },
  },
  {
    component: "Input",
    name: "submits with enter and clears",
    screen: "text",
    async run({ screen, term }) {
      const typed = (await screen.node(/^b:./)).text.slice("b:".length);
      await term.press("Enter");
      await screen.node(`submitted:b=${typed}`);
      await screen.node("b:");
    },
  },
  {
    component: "Input",
    name: "takes focus when clicked",
    screen: "text",
    skip: needsMouse,
    async run({ screen, term, click }) {
      await click(await screen.node("abcde"));
      await term.type("f");
      await screen.node("a:abcdef");
    },
  },
  {
    component: "Text",
    name: "selects a word with a double click",
    screen: "text",
    skip: needsMouse,
    async run({ screen, term, point }) {
      await term.dblclick(point(await screen.node("select these words"), 0.9));
      await screen.node("selected:words");
    },
  },
  {
    component: "Text",
    name: "selects from the first character with a drag",
    screen: "text",
    skip: needsMouse,
    async run({ screen, term, point }) {
      const words = await screen.node("select these words");
      await term.drag(point(words, 0.01), point(words, 0.99), { steps: 8 });
      await screen.node("selected:select these words");
    },
  },
  {
    component: "Text",
    name: "copies the selection",
    screen: "text",
    skip: () => NO_CLIPBOARD_READ,
  },
  {
    component: "Box",
    name: "lays out flex children by their grow and fills their backgrounds",
    screen: "boxes",
    async run({ screen, term, point }) {
      const [one, two, three] = [await screen.node("one"), await screen.node("two"), await screen.node("three")];
      const row = [one, two, three].map(size).join(", ");
      // fixme: placeholder copy
      assert(one.x < two.x && two.x < three.x, `expected one, two, three from left to right, got ${row}`);
      // fixme: placeholder copy
      assert(near(two.w, 2 * one.w, 16) && near(three.w, one.w, 16), `expected widths in the ratio 1:2:1, got ${row}`);
      await waitForPixels(term, [
        { ...point(one, 0.8), color: "#c02020" },
        { ...point(two, 0.8), color: "#20a020" },
        { ...point(three, 0.8), color: "#2040c0" },
      ]);
    },
  },
  {
    component: "Box",
    name: "draws its border and keeps content inside its padding",
    screen: "boxes",
    async run({ screen, term, rect, point, cells }) {
      const box = await rect("padded");
      const text = await screen.node("padded");
      // fixme: placeholder copy
      assert(text.x >= box.x + 24 && text.y >= box.y + 16, `expected the text inset by the padding of the box at ${box.x},${box.y}, got ${size(text)}`);
      if (cells) {
        await expect(term).toHaveText("┌");
        await expect(term).toHaveText("┘");
        return;
      }
      await waitForPixels(term, [
        { ...point(box, 0, 0, 1, 1), color: "#ffffff" },
        { ...point(box, 0, 0, 12, 12), color: "#e0e000" },
      ]);
    },
  },
  {
    component: "Box",
    name: "rounds its corners",
    screen: "boxes",
    skip: (row) => (row.renderer === "cells" ? CELLS_DRAW_SQUARE : null),
    async run({ term, rect, point }) {
      const box = await rect("round");
      await waitForPixels(term, [
        { ...point(box, 0, 0, 1, 1), color: BACKGROUND },
        { ...point(box, 1, 1, -2, -2), color: BACKGROUND },
        { ...point(box), color: "#00e0e0" },
      ]);
    },
  },
  {
    component: "Box",
    name: "changes background on hover",
    screen: "boxes",
    skip: needsMouse,
    async run({ screen, term, rect, point }) {
      const box = await rect("hover");
      const corner = point(box, 0, 0, 4, 4);
      await waitForPixels(term, [{ ...corner, color: "#404040" }]);
      await term.move(point(box));
      await screen.node("hover:in");
      await waitForPixels(term, [{ ...corner, color: "#ff40a0" }]);
      await term.move(point(await rect("padded")));
      await screen.node("hover:out");
      await waitForPixels(term, [{ ...corner, color: "#404040" }]);
    },
  },
  {
    component: "Link",
    name: "reports a click",
    screen: "boxes",
    skip: needsMouse,
    async run({ screen, click }) {
      await click(await screen.node("a link to click"));
      await screen.node("link:1");
    },
  },
  {
    component: "Image",
    name: "draws a local png",
    screen: "boxes",
    async run({ term, rect, point }) {
      const image = await rect("image");
      await waitForPixels(term, [
        { ...point(image, 0.2), color: "#ff8000" },
        { ...point(image, 0.8), color: "#0080ff" },
      ]);
    },
  },
  {
    component: "Scroll box",
    name: "scrolls with the mouse wheel",
    screen: "scroll",
    skip: needsMouse,
    async run({ screen, term, point }) {
      await screen.node("row 01");
      await term.wheel(3, point(await screen.node("row 03")));
      await screen.node(/^scrolled:[1-9]/);
      await screen.nodeGone("row 01");
    },
  },
  {
    component: "Scroll box",
    name: "scrolls with keys the app handles",
    screen: "scroll",
    async run({ screen, term }) {
      await term.press("End");
      await screen.node("row 30");
      await screen.nodeGone("row 01");
      await term.press("Home");
      await screen.node("row 01");
      await screen.node("scrolled:0");
      await term.press("Down");
      await screen.node("scrolled:48");
      await screen.nodeGone("row 01");
    },
  },
  {
    component: "Markdown",
    name: "draws a heading, a list, a code block and a link",
    screen: "scroll",
    async run({ screen, term, point, cells }) {
      const heading = await screen.node("Heading One");
      const paragraph = await screen.node("An intro paragraph.");
      await screen.node("apple");
      await screen.node("banana");
      const code = await screen.node("const answer = 42;");
      await screen.node("docs link");
      // fixme: placeholder copy
      assert(heading.y < paragraph.y && paragraph.y < code.y, `expected heading, paragraph, code from top to bottom, got ${[heading, paragraph, code].map(size).join(", ")}`);
      if (cells) {
        await expect(term).toHaveText("• apple");
        await expect(term).toHaveText("const answer = 42;");
      } else {
        // fixme: placeholder copy
        assert(heading.h > paragraph.h, `expected the heading taller than the paragraph, got ${size(heading)} and ${size(paragraph)}`);
      }
      await waitForPixels(term, [{ ...point(code, 0.9), color: "#402060" }]);
    },
  },
  {
    component: "Markdown",
    name: "follows a clicked link",
    screen: "scroll",
    skip: needsMouse,
    async run({ screen, click }) {
      const link = await screen.node("docs link");
      await click({ ...link, w: 8 });
      await screen.node("followed:https://example.invalid/docs");
    },
  },
  {
    component: "WebView",
    name: "loads a local page and reports its title",
    screen: "media",
    async run({ screen, term, rect, point, cells }) {
      await screen.node("web:page 42", FIRST_PAGE_UNDER_LOAD_MS);
      if (cells) {
        await expect(term).toHaveText(LIVE_VIEW);
        return;
      }
      await waitForPixels(term, [{ ...point(await rect("web")), color: "#c02080" }]);
    },
  },
  {
    component: "Video",
    name: "plays a bundled clip to the end",
    screen: "media",
    async run({ screen }) {
      await screen.node("once size:64x48");
      await screen.node("once:ended");
    },
  },
  {
    component: "Video",
    name: "draws the frames of a looping clip",
    screen: "media",
    async run({ screen, term, rect, point, cells }) {
      await screen.node("looping:playing");
      if (cells) {
        await expect(term.getByText(LIVE_VIEW)).toHaveCount(3);
        return;
      }
      await waitForPixels(term, [{ ...point(await rect("looping")), color: "#00c000", tolerance: 16 }]);
    },
  },
  {
    component: "Video",
    name: "keeps its last frame on screen after it ends",
    screen: "media",
    async run({ screen, term, rect, point, cells }) {
      await screen.node("once:ended");
      if (cells) return;
      await waitForPixels(term, [{ ...point(await rect("once")), color: "#00c000", tolerance: 16 }]);
    },
  },
];

const MOUSE_ACTIONS = ["click", "dblclick", "move", "down", "up", "drag", "wheel"];

async function untilReportingMouse(term) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    await term.waitForIdle(50);
    if ((await term.screen()).mouseTracking) return;
  }
  // fixme: placeholder copy
  throw new Error("expected the terminal to report the mouse again within 15000ms");
}

// tmux turns the terminal's mouse reporting off while it writes the app's graphics, so mouse input waits for tmux to finish.
function mouseAfterTmuxWrites(term) {
  return new Proxy(term, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      if (!MOUSE_ACTIONS.includes(key)) return value.bind(target);
      return async (...args) => {
        await untilReportingMouse(target);
        return value.apply(target, args);
      };
    },
  });
}

async function runChecklist(launch, row) {
  const socket = screenSocketPath();
  const started = start(launch, row, { app: APP, env: { PIXEL_SCREEN_SOCKET: socket, ...IGNORE_THIS_MACS_TRACKPAD } });
  const term = row.tmux ? mouseAfterTmuxWrites(started.term) : started.term;
  const screen = new Screen(socket);
  try {
    const { padding } = await term.info();
    const point = (box, fx = 0.5, fy = 0.5, dx = 0, dy = 0) => ({
      x: padding + box.x + box.w * fx + dx,
      y: padding + box.y + box.h * fy + dy,
    });
    const rect = async (name) => {
      const node = await screen.node(new RegExp(`^rect ${name}:`));
      const [x, y, w, h] = node.text.split(":")[1].split(",").map(Number);
      return { x, y, w, h };
    };
    const context = { term, screen, row, cells: row.renderer === "cells", point, rect, click: (box) => term.click(point(box)) };

    let shown = "text";
    await expect(term).toHaveTitle(/screen:text/);
    for (const check of CHECKS) {
      if (check.skip?.(row)) continue;
      try {
        if (check.screen !== shown) {
          await term.press(SCREEN_KEYS[check.screen]);
          await screen.node(`screen:${check.screen}`);
          shown = check.screen;
        }
        await check.run(context);
      } catch (error) {
        // fixme: placeholder copy
        error.message = `${check.component} ${check.name}, in "${row.name}": ${error.message}`;
        throw error;
      }
    }

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
    expect((await term.screen()).altScreen).toBe(false);
  } finally {
    screen.close();
    fs.rmSync(path.dirname(socket), { recursive: true, force: true });
  }
}

export function componentChecklists(group) {
  return ENVIRONMENTS.filter((row) => row.components === group).flatMap((row) => {
    // fixme: placeholder copy
    const unavailable = row.tmux && !installed("tmux") ? "tmux is not installed" : null;
    const skipped = CHECKS.map((check) => ({ check, reason: unavailable ?? check.skip?.(row) })).filter(({ reason }) => reason);
    return [
      {
        // fixme: placeholder copy
        title: `${row.name}: every component draws and responds`,
        skip: Boolean(unavailable),
        check: (launch) => runChecklist(launch, row),
      },
      ...skipped.map(({ check, reason }) => ({
        // fixme: placeholder copy
        title: `${row.name}: ${check.component} ${check.name} (skipped: ${reason})`,
        skip: true,
      })),
    ];
  });
}
