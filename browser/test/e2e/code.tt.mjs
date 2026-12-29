import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { MAC, sandbox, until } from "./harness.mjs";

const LINUX_COPY_KEYS = ["alt+c", "ctrl+shift+c"];
const BELOW_LOADING_BAR = 90;
const KEYWORD = "#ff00ff";
const ACCENT = "#00ffff";
const theme = { base: "dark", palette: { 12: ACCENT, 13: KEYWORD } };

async function findColor(term, color) {
  const wanted = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const { rgba, width } = await term.pixels();
  for (let i = BELOW_LOADING_BAR * width * 4; i < rgba.length; i += 4) {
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
  await term.click(await findColor(term, ACCENT));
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
    const { padding } = await term.info();
    const copyFromMenu = async () => {
      await term.click(word, { button: "right" });
      const item = await screen.settledNode("Copy");
      await screen.node(MAC ? "cmd+c" : "alt+c");
      await term.click({ x: padding + item.x + item.w / 2, y: padding + item.y + item.h / 2 });
    };
    const copies = [copyFromMenu, ...(MAC ? [] : LINUX_COPY_KEYS.map((key) => () => term.press(key)))];
    for (const copy of copies) {
      await term.setClipboard("");
      await copy();
      // fixme: placeholder copy
      expect(await until(() => term.clipboard(), "the copied code")).toBe(source.trimEnd());
    }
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
    await clickLink(term);
    // fixme: placeholder copy
    await until(async () => !(await findColor(term, ACCENT)), "the text file in place of the page with the link", 15000);
  } finally {
    await box.cleanup();
  }
});

test("a wide diagram opens at full size and closes again", async ({ launch }) => {
  const steps = Array.from({ length: 24 }, (_, index) => `s${index}[Step number ${index}]`).join(" --> ");
  const { box, file } = project({
    "wide.md": `\`\`\`mermaid\nflowchart LR\n${steps}\nstyle s0 fill:${KEYWORD}\nstyle s23 fill:${ACCENT}\n\`\`\`\n`,
  });
  const colorWidth = async (term, color) => {
    const start = await findColor(term, color);
    if (!start) return 0;
    const wanted = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
    const { rgba, width } = await term.pixels();
    let end = start.x;
    while (end < width && wanted.every((value, channel) => rgba[(start.y * width + end) * 4 + channel] === value)) end++;
    return end - start.x;
  };
  try {
    const term = box.open(launch, [file("wide.md")], { theme });
    await expect(term).toHaveTitle(/^wide\.md$/, { timeout: 60000 });
    const first = await waitForColor(term, KEYWORD);
    await waitForColor(term, ACCENT);
    await term.waitForStable(300);
    const small = await colorWidth(term, KEYWORD);
    await term.click(first);
    // fixme: placeholder copy
    await until(async () => (await colorWidth(term, KEYWORD)) > small * 3, "the first step at full size");
    expect(await findColor(term, ACCENT)).toBe(null);
    await term.press("Escape");
    // fixme: placeholder copy
    await until(async () => (await colorWidth(term, KEYWORD)) === small && (await findColor(term, ACCENT)), "the whole diagram in the page");
  } finally {
    await box.cleanup();
  }
});
