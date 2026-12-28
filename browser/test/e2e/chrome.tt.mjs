import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor, waitForColorGone } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { sandbox, until } from "./harness.mjs";
import shared from "../../../shared/dist/index.js";

const { APP_DIR_NAME } = shared;
const IGNORE_THIS_MACS_TRACKPAD = { NATIVE_SCROLL_HELPER: path.resolve(import.meta.dirname, "no-trackpad-helper") };
const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const SECOND = path.resolve(import.meta.dirname, "pages/second.html");
const MAGENTA = "#ff00ff";
const PAGE = { x: 0.5, y: 0.3 };
const NEW_TAB_CARD = { x: 0.5, y: 0.14 };
const PAGE_MENU_BUTTON = { col: 98, row: 0 };
const MAC = process.platform === "darwin";
const PALETTE_KEY = MAC ? "cmd+p" : "ctrl+k";
const CLOSE_TAB_KEY = MAC ? "cmd+w" : "ctrl+w";

function startOf(full, length = 3) {
  return (drawn) => drawn.nodes.find((node) => node.text.length >= length && full.startsWith(node.text.replace(/…$/, "")));
}

function showsRows(titles) {
  return (drawn) => {
    const texts = drawn.nodes.filter((node) => node.text);
    const alone = (row) => texts.every((node) => node === row || node.y >= row.y + row.h || row.y >= node.y + node.h);
    return texts
      .filter((node) => node.text === titles[0])
      .some((top) => {
        const rows = texts.filter((node) => node.y >= top.y);
        return rows.length === titles.length && rows.every((row, i) => row.text === titles[i] && alone(row));
      });
  };
}

test("browser chrome shows the address, tabs, new tab card, palette, page menu and settings", async ({ launch }) => {
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const { padding } = await term.info();
  const clickNode = (node) => term.click({ x: padding + node.x + node.w / 2, y: padding + node.y + node.h / 2 });

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(term, PAGE, MAGENTA);
    // fixme: placeholder copy
    await screen.until(startOf(FIRST), "the page's address in the tab strip");

    await term.press("ctrl+t");
    await waitForColorGone(term, NEW_TAB_CARD, MAGENTA);
    await term.press("Escape");
    await waitForColor(term, NEW_TAB_CARD, MAGENTA);

    await term.press("ctrl+t");
    await term.type(SECOND);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^second$/);
    // fixme: placeholder copy
    await screen.until(startOf("first"), "the first tab's title in the tab strip");
    await term.press(CLOSE_TAB_KEY);
    await expect(term).toHaveTitle(/^first$/);
    // fixme: placeholder copy
    await screen.until((drawn) => !startOf("second")(drawn) && drawn, "only one tab");

    await term.press(PALETTE_KEY);
    await screen.node("Record page");
    await screen.node("ctrl+shift+r");
    await term.press("Escape");
    await screen.waitForGone("Record page");

    await term.click(PAGE_MENU_BUTTON);
    await screen.node("Record");
    await clickNode(await screen.node("Settings"));
    await screen.waitForText("Search engine");
    await term.press("Escape");
    await screen.waitForGone("Search engine");

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});

test("a new tab with nothing typed lists the pages visited last, and picking one opens it", async ({ launch }) => {
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const listed = showsRows(["second", "first"]);
  // fixme: placeholder copy
  const recentRows = () => screen.until(listed, "only the titles of both visited pages, newest first");
  // fixme: placeholder copy
  const recentRowsGone = () => screen.until((drawn) => !listed(drawn), "no visited pages");

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await term.press("ctrl+t");
    await term.type(SECOND);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^second$/);

    await term.press("ctrl+t");
    await recentRows();

    await term.type("zzzz");
    await recentRowsGone();
    for (let i = 0; i < 4; i++) await term.press("Backspace");
    await recentRows();

    await term.press("Down");
    await term.press("Down");
    await term.press("Enter");
    await expect(term).toHaveTitle(/^first$/);
    await recentRowsGone();
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});

test("a new tab lists the last 100 pages visited and tab history lists them all, and the wheel and arrow keys scroll both", async ({ launch }) => {
  const box = sandbox(IGNORE_THIS_MACS_TRACKPAD);
  const profile = path.join(box.env.TERMINAL_BROWSER_APPDATA, APP_DIR_NAME);
  fs.mkdirSync(profile, { recursive: true });
  const visited = Array.from({ length: 120 }, (_, i) => ({
    url: `https://example.com/${i + 1}`,
    title: `page ${i + 1}`,
    favicon: null,
    visits: 1,
    lastVisit: Date.now() - (i + 1) * 60000,
  }));
  fs.writeFileSync(path.join(profile, "recent-urls.json"), JSON.stringify(visited));
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const { padding } = await term.info();

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await term.press("ctrl+t");
    const row = await screen.settledNode("page 3");
    await screen.node("page 5");
    await screen.nodeGone("page 6");
    await term.wheel(5, { x: padding + row.x + row.w / 2, y: padding + row.y + row.h / 2 });
    await screen.node("page 8");
    await screen.nodeGone("page 1");

    await term.press("Up");
    await screen.node("page 99");
    await screen.nodeGone("page 100");
    await term.press("Down");
    await screen.node("page 1");

    for (let i = 0; i < 13; i++) await term.press("Down");
    await screen.node("page 12");
    await screen.nodeGone("page 1");
    await term.resize(100, 14);
    await screen.nodeGone("page 8");
    await screen.node("page 12");
    await term.type("page 7");
    await screen.nodeGone("page 12");

    await term.resize(100, 30);
    for (let i = 0; i < 6; i++) await term.press("Backspace");
    await term.type("history");
    await screen.node("Tab history");
    await term.press("Enter");
    const newest = await screen.settledNode("page 3");
    await screen.nodeGone("page 14");
    await term.wheel(5, { x: padding + newest.x + newest.w / 2, y: padding + newest.y + newest.h / 2 });
    await screen.node("page 12");
    await screen.nodeGone("page 1");
    await term.press("Up");
    await screen.node("page 120");
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});

test("editing the address lists results once something is typed, and picking one opens it in the same tab", async ({ launch }) => {
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const editKey = MAC ? "cmd+l" : "ctrl+l";

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await term.press(editKey);
    await screen.node(`file://${FIRST}`);
    await term.type(SECOND);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^second$/);

    await term.press(editKey);
    await screen.settledNode(`file://${SECOND}`);
    expect(startOf(FIRST)(screen.latest)).toBe(undefined);
    await term.press("Down");
    await term.type("first");
    // fixme: placeholder copy
    await screen.until(startOf(FIRST), "the first page in the results");
    await term.press("Enter");
    await expect(term).toHaveTitle(/^first$/);
    await screen.nodeGone("first");
    await screen.nodeGone("second");
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});

test("an address being edited is never sent for suggestions, and picking a suggestion searches for it", async ({ launch }) => {
  const asked = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const query = url.searchParams.get("q");
    if (url.pathname === "/suggest") {
      asked.push(query);
      response.end(JSON.stringify([query, ["node.js"]]));
    } else response.writeHead(200, { "content-type": "text/html" }).end(`<title>searched ${query}</title>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const home = fs.mkdtempSync("/tmp/tbh-");
  const config = path.join(home, ".config", "terminal-browser");
  fs.mkdirSync(config, { recursive: true });
  const settings = { "search.engine": `localhost:${server.address().port}/search?q=%s`, "search.suggestions": `${origin}/suggest?q=%s` };
  fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify(settings));
  const box = sandbox({}, { home });
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [`${origin}/private`], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);

  try {
    await expect(term).toHaveTitle("searched null", { timeout: 60000 });
    await term.press(MAC ? "cmd+l" : "ctrl+l");
    await screen.node(`${origin}/private`);
    await term.press("Right");
    await term.type("/token");
    await screen.node(`${origin}/private/token`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(asked).toEqual([]);

    for (let i = 0; i < `${origin}/private/token`.length; i++) await term.press("Backspace");
    await term.type("nod");
    await screen.node("node.js");
    expect(asked.every((query) => "nod".startsWith(query))).toBe(true);
    await term.press("Down");
    await term.press("Enter");
    await expect(term).toHaveTitle("searched node.js");
  } finally {
    screen.close();
    server.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("localhost pages show their url in an inactive tab and in the pages visited last", async ({ launch }) => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end("<title>local app</title>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const local = `localhost:${server.address().port}/app`;
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [local], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);

  try {
    await expect(term).toHaveTitle(/^local app$/, { timeout: 60000 });
    await screen.node(`localhost:${server.address().port}`);

    await term.press("ctrl+t");
    await term.type(SECOND);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^second$/);
    await screen.node(local);
    await screen.nodeGone("local app");

    await term.press("ctrl+t");
    // fixme: placeholder copy
    await screen.until(showsRows(["second", local]), "the other page's title and the localhost page's url");
  } finally {
    screen.close();
    server.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});

test("clicking the corner of a tab's close button closes the tab, and clicking the title switches to it", async ({ launch }) => {
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const { padding } = await term.info();
  const open = async (file, title) => {
    await term.press("ctrl+t");
    await term.type(file);
    await term.press("Enter");
    await expect(term).toHaveTitle(title);
  };

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    await open(SECOND, /^second$/);
    const first = await screen.settledNode("first");
    const corner = { x: padding + first.x - first.h * 1.3, y: padding + first.y + 1 };
    const icon = { x: Math.round(padding + first.x - first.h), y: Math.round(padding + first.y), w: Math.round(first.h * 0.7), h: Math.round(first.h) };
    await term.move(corner);
    await until(async () => {
      const { rgba } = await term.pixels({ region: icon });
      return rgba.some((value, i) => value !== rgba[i % 4]);
      // fixme: placeholder copy
    }, "the close icon on the first tab");
    await term.click(corner);
    // fixme: placeholder copy
    await screen.until((drawn) => !startOf("first")(drawn) && !startOf("second")(drawn) && drawn, "only the second tab, showing its address");
    await expect(term).toHaveTitle(/^second$/);

    await open(FIRST, /^first$/);
    const second = await screen.settledNode("second");
    await term.click({ x: padding + second.x + second.w / 2, y: padding + second.y + second.h / 2 });
    await expect(term).toHaveTitle(/^second$/);
    await screen.node("first");
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});

test("tabs get their own row above the address once there are two, and one escape cancels editing the address", async ({ launch }) => {
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [FIRST], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const typed = `file://${FIRST}`;
  const editing = (drawn) => drawn.nodes.some((node) => node.text === typed);

  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    // fixme: placeholder copy
    const alone = await screen.until(startOf(FIRST), "the page's address");
    await screen.nodeGone("first");

    await term.press(MAC ? "cmd+l" : "ctrl+l");
    // fixme: placeholder copy
    await screen.until(editing, "the address being edited");
    await term.press("Escape");
    // fixme: placeholder copy
    await screen.until((drawn) => !editing(drawn), "the edit cancelled");

    await term.press("ctrl+t");
    await term.type(SECOND);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^second$/);
    const tab = await screen.settledNode("second");
    // fixme: placeholder copy
    const address = await screen.until(startOf(SECOND), "the second page's address");
    expect(tab.y).toBe(alone.y);
    expect(address.y).toBeGreaterThan(tab.y + tab.h);

    await term.resize(100, 3);
    // fixme: placeholder copy
    await screen.until((drawn) => !startOf(SECOND)(drawn) && startOf("second")(drawn), "only the tabs in a pane too short for two rows");
    await term.resize(100, 30);
    // fixme: placeholder copy
    await screen.until(startOf(SECOND), "the address back in a taller pane");

    await term.press(CLOSE_TAB_KEY);
    await expect(term).toHaveTitle(/^first$/);
    await screen.nodeGone("first");
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
});

test("clicking a close button again and again closes the next tab each time without moving the mouse", async ({ launch }) => {
  const home = fs.mkdtempSync("/tmp/tbh-");
  const config = path.join(home, ".config", "terminal-browser");
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ "tabs.scroll": "on" }));
  const titles = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
  const files = titles.map((title) => path.join(home, `${title}.html`));
  titles.forEach((title, i) => fs.writeFileSync(files[i], `<title>${title}</title>`));
  const box = sandbox(IGNORE_THIS_MACS_TRACKPAD, { home });
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [files[0]], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const { padding } = await term.info();

  try {
    await expect(term).toHaveTitle("alpha", { timeout: 60000 });
    for (let i = 1; i < files.length; i++) {
      await term.press("ctrl+t");
      await term.type(files[i]);
      await term.press("Enter");
      await expect(term).toHaveTitle(titles[i]);
    }
    const start = await screen.settledNode("echo");
    const spot = { x: padding + start.x - start.h * 0.8, y: padding + start.y + start.h / 2 };
    await term.move(spot);
    for (const [closed, next] of [["echo", "foxtrot"], ["foxtrot", "delta"], ["delta", "charlie"], ["charlie", "bravo"]]) {
      await term.click(spot);
      await screen.nodeGone(closed);
      const node = await screen.settledNode(next);
      expect(Math.abs(node.x - start.x)).toBeLessThan(2);
    }
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("with scrollable tabs, narrowing the window keeps the selected tab in view, and renaming a cut off tab scrolls to it", async ({ launch }) => {
  const home = fs.mkdtempSync("/tmp/tbh-");
  const config = path.join(home, ".config", "terminal-browser");
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ "tabs.scroll": "on" }));
  const titles = ["alpha", "bravo", "charlie", "delta"];
  const files = titles.map((title) => path.join(home, `${title}.html`));
  titles.forEach((title, i) => fs.writeFileSync(files[i], `<title>${title}</title>`));
  const box = sandbox(IGNORE_THIS_MACS_TRACKPAD, { home });
  const screenSocket = screenSocketPath();
  const term = box.open(launch, [files[0]], { cols: 100, env: { PIXEL_SCREEN_SOCKET: screenSocket } });
  const screen = new Screen(screenSocket);
  const { padding } = await term.info();
  const inside = (title) => async () => {
    const { width } = await term.pixels();
    const node = screen.latest.nodes.find((candidate) => candidate.text === title);
    return node && node.x >= 0 && node.x + node.w <= width - padding * 2;
  };

  try {
    await expect(term).toHaveTitle("alpha", { timeout: 60000 });
    for (let i = 1; i < files.length; i++) {
      await term.press("ctrl+t");
      await term.type(files[i]);
      await term.press("Enter");
      await expect(term).toHaveTitle(titles[i]);
    }
    await screen.settledNode("delta");
    await term.resize(60, 30);
    // fixme: placeholder copy
    await until(inside("delta"), "the selected tab inside the narrowed window");

    const delta = await screen.settledNode("delta");
    await term.wheel(-40, { x: padding + delta.x, y: padding + delta.y + delta.h / 2 });
    // fixme: placeholder copy
    await until(inside("alpha"), "the tab strip scrolled back to the first tab");
    const alpha = await screen.settledNode("alpha");
    const bravo = await screen.settledNode("bravo");
    const charlieX = bravo.x + (bravo.x - alpha.x);
    await term.click({ x: padding + charlieX - alpha.h, y: padding + alpha.y + alpha.h / 2 }, { button: "right" });
    const rename = await screen.settledNode("Rename tab");
    await term.click({ x: padding + rename.x + rename.w / 2, y: padding + rename.y + rename.h / 2 });
    await screen.nodeGone("Rename tab");
    await term.type("renamed");
    // fixme: placeholder copy
    await until(inside("renamed"), "the name being typed inside the window");
    await term.press("Enter");
    await screen.settledNode("renamed");
    expect(await inside("renamed")()).toBe(true);
  } finally {
    screen.close();
    await box.cleanup();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});
