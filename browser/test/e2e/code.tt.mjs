import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { MAC, sandbox, until } from "./harness.mjs";

const COPY_KEY = MAC ? "cmd+c" : "ctrl+c";
const LINK = { x: 200, y: 160 };
const KEYWORD = "#ff00ff";
const TARGET = "#00ffff";
const theme = { base: "dark", palette: { 12: TARGET, 13: KEYWORD } };

async function hasColor(term, color) {
  const wanted = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const { rgba } = await term.pixels();
  for (let i = 0; i < rgba.length; i += 4) if (wanted.every((value, channel) => rgba[i + channel] === value)) return true;
  return false;
}

function waitForColor(term, color) {
  // fixme: placeholder copy
  return until(() => hasColor(term, color), `${color} on the screen`);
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
    await term.press(MAC ? "cmd+a" : "ctrl+a");
    await term.press(COPY_KEY);
    // fixme: placeholder copy
    await until(async () => (await term.clipboard()) === source.trimEnd(), "the code without line numbers on the clipboard");
  } finally {
    await box.cleanup();
  }
});

test("a line link scrolls to its line and marks it", async ({ launch }) => {
  const { box, file } = project({ "long.py": "value\n".repeat(300) });
  try {
    const term = box.open(launch, [`${file("long.py")}#L250`], { theme });
    await expect(term).toHaveTitle(/^long\.py$/, { timeout: 60000 });
    await waitForColor(term, TARGET);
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
    const term = box.open(launch, [file("notes.md")]);
    await expect(term).toHaveTitle(/^notes\.md$/, { timeout: 60000 });
    await term.waitForStable(300);
    await term.click(LINK);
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
    await waitForColor(term, TARGET);
    await term.waitForStable(300);
    await term.click(LINK);
    // fixme: placeholder copy
    await until(async () => !(await hasColor(term, TARGET)), "the text file in place of the page with the link", 15000);
  } finally {
    await box.cleanup();
  }
});
