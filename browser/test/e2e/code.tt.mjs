import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { MAC, sandbox, until } from "./harness.mjs";

const KEYWORD = "#ff00ff";
const ACCENT = "#00ffff";
const theme = { base: "dark", palette: { 12: ACCENT, 13: KEYWORD } };

async function findColor(term, color, top = 0) {
  const wanted = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const { rgba, width } = await term.pixels();
  for (let i = Math.floor(top) * width * 4; i < rgba.length; i += 4) {
    if (wanted.every((value, channel) => rgba[i + channel] === value)) {
      return { x: (i / 4) % width, y: Math.floor(i / 4 / width) };
    }
  }
  return null;
}

function waitForColor(term, color) {
  // fixme: placeholder copy
  return until(() => findColor(term, color), `${color} on the screen`);
}

async function clickLink(term) {
  await waitForColor(term, ACCENT);
  await term.waitForStable(300);
  const link = await findColor(term, ACCENT);
  await term.click(link);
  return link;
}

function project(files) {
  const box = sandbox();
  for (const [name, source] of Object.entries(files)) fs.writeFileSync(path.join(box.dir, name), source);
  return { box, file: (name) => path.join(box.dir, name) };
}

test("a code file opens highlighted and copies without line numbers", async ({ launch }) => {
  const source = "const first = 1;\n\nconst third = 3;\n";
  const { box, file } = project({ "main.ts": source });
  const screenSocket = screenSocketPath();
  const screen = new Screen(screenSocket);
  try {
    const term = box.open(launch, [file("main.ts")], { theme, env: { PIXEL_SCREEN_SOCKET: screenSocket } });
    await expect(term).toHaveTitle(/^main\.ts$/, { timeout: 60000 });
    const word = await waitForColor(term, KEYWORD);
    await term.click(word);
    await term.waitForStable(300);
    const unselected = Buffer.from((await term.pixels()).rgba);
    await term.press(MAC ? "cmd+a" : "ctrl+a");
    // fixme: placeholder copy
    await until(async () => !unselected.equals((await term.pixels()).rgba), "the selection to show");
    await term.click(word, { button: "right" });
    const item = await screen.settledNode("Copy");
    const { padding } = await term.info();
    await term.click({ x: padding + item.x + item.w / 2, y: padding + item.y + item.h / 2 });
    // fixme: placeholder copy
    const copied = await until(() => term.clipboard(), "the copied code");
    expect(copied).toBe(source.trimEnd());
  } finally {
    screen.close();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    await box.cleanup();
  }
});

test("a line link scrolls to its line and marks it", async ({ launch }) => {
  const { box, file } = project({ "long.py": "value\n".repeat(300) });
  try {
    const term = box.open(launch, [`${file("long.py")}#L250`], { theme });
    await expect(term).toHaveTitle(/^long\.py$/, { timeout: 60000 });
    await waitForColor(term, ACCENT);
  } finally {
    await box.cleanup();
  }
});

test("a page linked from markdown still loads its own script", async ({ launch }) => {
  const { box, file } = project({
    "notes.md": "[open the page](./page.html)\n",
    "page.html": '<title>waiting</title><script src="./page.js"></script>',
    "page.js": 'document.title = "script ran";',
  });
  try {
    const term = box.open(launch, [file("notes.md")], { theme });
    await expect(term).toHaveTitle(/^notes\.md$/, { timeout: 60000 });
    await clickLink(term);
    await expect(term).toHaveTitle(/^script ran$/, { timeout: 15000 });
  } finally {
    await box.cleanup();
  }
});

test("a markdown link to a very large code file opens it as text", async ({ launch }) => {
  const { box, file } = project({
    "notes.md": "[open the file](./large.py)\n",
    "large.py": `value = "${"text ".repeat(200)}"\n`.repeat(6_000),
  });
  try {
    const term = box.open(launch, [file("notes.md")], { theme });
    await expect(term).toHaveTitle(/^notes\.md$/, { timeout: 60000 });
    const link = await clickLink(term);
    // fixme: placeholder copy
    await until(async () => !(await findColor(term, ACCENT, link.y)), "the text file in place of the page with the link", 15000);
  } finally {
    await box.cleanup();
  }
});
