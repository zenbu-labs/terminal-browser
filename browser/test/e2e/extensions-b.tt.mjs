import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng, waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { MAC, sandbox, until } from "./harness.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const FIRST_URL = `file://${FIRST}`;
const PICKER = path.resolve(import.meta.dirname, "extensions/picker");
const MAGENTA = "#ff00ff";
const TEAL = "#009688";
const PURPLE = "#9c27b0";
const PALETTE_KEY = MAC ? "cmd+p" : "ctrl+k";
const URL_KEY = MAC ? "cmd+l" : "ctrl+l";
const PAUSE_MS = Number(process.env.EXTENSIONS_PAUSE_MS ?? 1000);
const PAGE_SPOT = { x: 0.35, y: 0.45 };
const BANNER = { x: 0.08, y: 0.12 };

const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));

function near(a, b, slack = 6) {
  return [1, 3, 5].every((at) => Math.abs(parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16)) <= slack);
}

async function colorBox(term, color) {
  const shot = readPng((await term.screenshot({ name: "find" })).path);
  let box = null;
  for (let y = 0; y < shot.height; y += 2) {
    for (let x = 0; x < shot.width; x += 2) {
      if (!near(shot.hexAt(x, y), color)) continue;
      box = box
        ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) }
        : { x0: x, y0: y, x1: x, y1: y };
    }
  }
  return box && { ...box, cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, w: box.x1 - box.x0, h: box.y1 - box.y0 };
}

async function cdpTargets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return response.json();
}

async function evaluate(port, urlPrefix, expression) {
  const target = await until(
    async () => (await cdpTargets(port)).find((entry) => entry.url.startsWith(urlPrefix) && entry.webSocketDebuggerUrl),
    `a page at ${urlPrefix}`,
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  try {
    const reply = await new Promise((resolve) => {
      socket.onmessage = (event) => resolve(JSON.parse(event.data));
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
    });
    return reply.result?.result?.value;
  } finally {
    socket.close();
  }
}

function rectByText(text) {
  return `(() => {
    const wanted = ${JSON.stringify(text)};
    const all = [...document.querySelectorAll("body *")].filter((element) => {
      const box = element.getBoundingClientRect();
      return (element.textContent || "").trim() === wanted && box.width > 0 && box.height > 0;
    });
    const smallest = all.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height)[0];
    if (!smallest) return null;
    const box = smallest.getBoundingClientRect();
    return { x: box.x, y: box.y, w: box.width, h: box.height, dpr: devicePixelRatio };
  })()`;
}

class Browser {
  constructor(launch, args = [FIRST]) {
    this.box = sandbox();
    this.socket = screenSocketPath();
    this.term = this.box.open(launch, args, { env: { PIXEL_SCREEN_SOCKET: this.socket } });
    this.screen = new Screen(this.socket);
  }

  async ready() {
    await expect(this.term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(this.term, { x: 0.5, y: 0.3 }, MAGENTA);
    const { padding } = await this.term.info();
    this.padding = padding;
    const magenta = await colorBox(this.term, MAGENTA);
    this.page = { x: magenta.x0, y: magenta.y0, w: magenta.w, h: magenta.h };
    this.cdpPort = (await this.box.browsers())[0].cdpPort;
  }

  cli(args) {
    return this.box.cli(["extensions", ...args]);
  }

  async loadPicker() {
    await this.cli(["load", PICKER]);
    this.pickerId = (await this.cli(["list", "--json"])).match(/"id": "(\w+)"/)[1];
  }

  spot(at = PAGE_SPOT) {
    return { x: this.page.x + this.page.w * at.x, y: this.page.y + this.page.h * at.y };
  }

  async rightClickPage(at) {
    await this.term.click(this.spot(at), { button: "right" });
  }

  async nodeCenter(text) {
    const node = await this.screen.settledNode(text);
    return { x: this.padding + node.x + node.w / 2, y: this.padding + node.y + node.h / 2 };
  }

  async clickNode(text) {
    await this.term.click(await this.nodeCenter(text));
  }

  async hoverNode(text) {
    await this.term.move(await this.nodeCenter(text));
  }

  async clickInPage(urlPrefix, text) {
    const rect = await until(() => evaluate(this.cdpPort, urlPrefix, rectByText(text)), `${JSON.stringify(text)} in ${urlPrefix}`);
    await this.term.click({ x: this.page.x + (rect.x + rect.w / 2) * rect.dpr, y: this.page.y + (rect.y + rect.h / 2) * rect.dpr });
  }

  async clickSelector(urlPrefix, selector) {
    const expression = `(() => {
      const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
      return box && { x: box.x, y: box.y, w: box.width, h: box.height, dpr: devicePixelRatio };
    })()`;
    const rect = await until(() => evaluate(this.cdpPort, urlPrefix, expression), `${selector} in ${urlPrefix}`);
    await this.term.click({ x: this.page.x + (rect.x + rect.w / 2) * rect.dpr, y: this.page.y + (rect.y + rect.h / 2) * rect.dpr });
  }

  pageText(urlPrefix) {
    return evaluate(this.cdpPort, urlPrefix, "document.body.innerText").then((text) => text ?? "");
  }

  banner() {
    return evaluate(this.cdpPort, FIRST_URL, 'document.getElementById("picker")?.textContent ?? ""').then((text) => text ?? "");
  }

  waitForBanner(wanted, timeout = 15000) {
    return until(async () => {
      const text = await this.banner().catch(() => "");
      return (typeof wanted === "string" ? text === wanted : wanted.test(text)) && text;
    }, `the Picker banner to say ${JSON.stringify(String(wanted))}`, timeout);
  }

  waitForPageText(urlPrefix, wanted, timeout = 15000) {
    return until(async () => {
      const text = await this.pageText(urlPrefix).catch(() => "");
      return (typeof wanted === "string" ? text.includes(wanted) : wanted.test(text)) && text;
    }, `${JSON.stringify(String(wanted))} on ${urlPrefix}`, timeout);
  }

  async close() {
    this.screen.close();
    await this.box.cleanup();
    fs.rmSync(path.dirname(this.socket), { recursive: true, force: true });
  }
}

test("extension items in the page menu: submenus, radio, checkbox, contexts and onClicked", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.loadPicker();
    await pause();

    await until(async () => {
      await browser.rightClickPage();
      const found = await screen.node("Picker", 1500).catch(() => null);
      if (!found) await term.press("Escape");
      return found;
    }, "Picker's items in the page menu");
    expect(screen.latest.text).not.toContain("Only on https pages");
    expect(screen.latest.text).not.toContain("Open this link with Picker");
    await pause();
    await term.press("Escape");
    await screen.nodeGone("Picker");
    await browser.rightClickPage({ x: 0.85, y: 0.1 });
    await screen.node("Open this link with Picker");
    expect(screen.latest.text).not.toContain("Paint page");
    await pause(PAUSE_MS * 1.5);
    await browser.clickNode("Open this link with Picker");
    await browser.waitForBanner("Link: second.html");
    await pause();

    await browser.rightClickPage();
    await browser.hoverNode("Picker");
    await screen.node("Paint page");
    await screen.node("Bold text");
    await pause();
    await browser.clickNode("Paint page");
    await browser.waitForBanner("Painted orange");
    await pause(PAUSE_MS * 1.5);

    await browser.rightClickPage();
    await browser.hoverNode("Picker");
    await browser.hoverNode("Color");
    await screen.node("Orange");
    await screen.node("Purple");
    await pause(PAUSE_MS * 1.5);
    await browser.clickNode("Teal");
    await browser.waitForBanner("Color: teal");
    await waitForColor(term, BANNER, TEAL);
    await pause(PAUSE_MS * 1.5);

    await browser.rightClickPage();
    await browser.hoverNode("Picker");
    await pause();
    await browser.clickNode("Bold text");
    await browser.waitForBanner("Bold: on");
    await pause();
    await browser.rightClickPage();
    await browser.hoverNode("Picker");
    await pause(PAUSE_MS * 1.5);
    await browser.clickNode("Bold text");
    await browser.waitForBanner("Bold: off");
    await pause();

  } finally {
    await browser.close();
  }
});

test("the page menu works from the keyboard", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.loadPicker();
    await until(async () => {
      await browser.rightClickPage();
      const found = await screen.node("Picker", 1500).catch(() => null);
      await term.press("Escape");
      return found;
    }, "Picker's items in the page menu");
    await screen.nodeGone("Picker");
    await pause();

    await browser.rightClickPage();
    await screen.node("Picker");
    await pause();
    for (const key of ["Down", "Down", "Right", "Down", "Right", "Down", "Down"]) {
      await term.press(key);
      await pause(PAUSE_MS * 0.6);
    }
    await screen.node("Purple");
    await pause();
    await term.press("Enter");
    await browser.waitForBanner("Color: purple");
    await waitForColor(term, BANNER, PURPLE);
    await pause();

    await browser.rightClickPage();
    await screen.node("Picker");
    await pause();
    await term.press("Down");
    await term.press("Down");
    await term.press("Right");
    await screen.node("Paint page");
    await pause();
    await term.press("Left");
    await pause();
    await term.press("Escape");
    await screen.nodeGone("Picker");
    expect(await browser.banner()).toBe("Color: purple");
    await pause();
  } finally {
    await browser.close();
  }
});

test("extension items in the toolbar icon's right-click menu", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.box.cli(["config", "set", "toolbar.extensions", "on"]);
    await browser.loadPicker();
    const badge = await screen.settledNode("M1");
    const icon = { x: browser.padding + badge.x - 10, y: browser.padding + badge.y - 10 };
    await pause(PAUSE_MS * 2);
    await term.move(icon);
    await pause();
    await term.click(icon, { button: "right" });
    await screen.node("Picker action item");
    await screen.node("Manage extension");
    expect(screen.latest.text).not.toContain("Paint page");
    await pause(PAUSE_MS * 1.5);
    await browser.clickNode("Picker action item");
    await browser.waitForBanner("From the action menu");
    await screen.node("A");
    await pause(PAUSE_MS * 1.5);

    await term.click({ x: icon.x, y: icon.y + 4 });
    await browser.waitForBanner("Action clicked");
    await pause(PAUSE_MS * 1.5);
  } finally {
    await browser.close();
  }
});

test("a shortcut recorded on the shortcuts page runs the extension's command", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term } = browser;
  const page = "terminal-browser://extensions";
  try {
    await browser.ready();
    await browser.loadPicker();
    await pause();
    await term.press(PALETTE_KEY);
    await term.type("Extens");
    await pause();
    await term.press("Enter");
    await browser.waitForPageText(page, "Picker");
    await pause();
    await browser.clickInPage(page, "Keyboard shortcuts");
    await browser.waitForPageText(`${page}/shortcuts`, "Paint the page now");
    await browser.waitForPageText(`${page}/shortcuts`, "Not set");
    await pause(PAUSE_MS * 1.5);

    const record = async (command, keys, shown) => {
      await browser.clickSelector(`${page}/shortcuts`, `button[data-command="${command}"]`);
      await browser.waitForPageText(`${page}/shortcuts`, "Press a shortcut…");
      await pause();
      await term.press(keys);
      await browser.waitForPageText(`${page}/shortcuts`, shown);
      await pause();
    };
    await record("paint-now", "alt+shift+y", "alt+shift+y");
    await record("_execute_action", "alt+shift+u", "alt+shift+u");
    await browser.clickSelector(`${page}/shortcuts`, 'button[data-command="_execute_action"]');
    await pause();
    await term.press("Backspace");
    await until(async () => !(await browser.pageText(`${page}/shortcuts`)).includes("alt+shift+u"), "Backspace to clear the shortcut");
    await pause();
    await record("_execute_action", "alt+shift+u", "alt+shift+u");
    await pause();

    await term.press(URL_KEY);
    await pause(400);
    await term.type(FIRST_URL);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^first$/);
    await pause();
    await term.press("alt+shift+y");
    await browser.waitForBanner(/^Shortcut .+: paint-now$/);
    await pause(PAUSE_MS * 1.5);
    await term.press("alt+shift+u");
    await browser.waitForBanner("Action clicked");
    await pause();
  } finally {
    await browser.close();
  }
});

test("an extension's omnibox keyword in the address bar", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.loadPicker();
    await pause();

    await term.press(URL_KEY);
    await pause();
    await term.type("pk", { delay: 120 });
    await pause(400);
    await term.type(" ");
    await screen.node("Picker");
    await pause();
    await term.type("hello", { delay: 120 });
    await screen.node("Paint hello with Picker");
    await screen.node("teal banner saying hello");
    await screen.node("purple banner saying hello");
    await pause(PAUSE_MS * 1.5);
    await term.press("Down");
    await pause(500);
    await term.press("Down");
    await pause(PAUSE_MS);
    await term.press("Enter");
    await browser.waitForBanner("Omnibox: purple hello (currentTab)");
    await waitForColor(term, BANNER, PURPLE);
    await pause(PAUSE_MS * 1.5);

    await term.press(URL_KEY);
    await pause();
    await term.type("pk", { delay: 120 });
    await pause(400);
    await term.press("Tab");
    await screen.node("Picker");
    await pause();
    await term.type("x");
    await pause(500);
    await term.press("Backspace");
    await pause(500);
    await term.press("Backspace");
    await screen.nodeGone("Picker");
    await pause(PAUSE_MS);
    await term.type(" teal", { delay: 120 });
    await screen.node("Picker");
    await pause();
    await term.press("Enter");
    await browser.waitForBanner("Omnibox: teal (currentTab)");
    await waitForColor(term, BANNER, TEAL);
    await pause(PAUSE_MS * 1.5);

    await term.press(MAC ? "cmd+t" : "ctrl+t");
    await pause(400);
    await term.type("pk orange", { delay: 100 });
    await screen.node("Paint orange with Picker");
    await pause();
    await term.press("Enter");
    await browser.waitForBanner("Omnibox: orange (newForegroundTab)");
    await pause();
  } finally {
    await browser.close();
  }
});
