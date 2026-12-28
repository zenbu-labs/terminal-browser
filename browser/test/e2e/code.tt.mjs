import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { MAC, sandbox, until } from "./harness.mjs";

const COPY_KEY = MAC ? "cmd+c" : "ctrl+c";
const KEYWORD = "#ff00ff";
const ACCENT = "#00ffff";
const theme = { base: "dark", palette: { 12: ACCENT, 13: KEYWORD } };

async function findColor(term, color) {
  const wanted = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const { rgba, width } = await term.pixels();
  for (let i = 0; i < rgba.length; i += 4) {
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
  try {
    const term = box.open(launch, [file("main.ts")], { theme });
    await expect(term).toHaveTitle(/^main\.ts$/, { timeout: 60000 });
    await waitForColor(term, KEYWORD);
    await term.click({ col: 30, row: 5 });
    await term.waitForStable(300);
    const unselected = Buffer.from((await term.pixels()).rgba);
    await term.press(MAC ? "cmd+a" : "ctrl+a");
    // fixme: placeholder copy
    await until(async () => !unselected.equals((await term.pixels()).rgba), "the selection to show");
    await term.press(COPY_KEY);
    // fixme: placeholder copy
    const copied = await until(() => term.clipboard(), "the copied code");
    expect(copied).toBe(source.trimEnd());
  } finally {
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
    "large.py": "value = 1\n".repeat(600_000),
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
