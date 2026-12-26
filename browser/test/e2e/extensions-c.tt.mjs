import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng, waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { CLI, sandbox, until } from "./harness.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const SECOND = path.resolve(import.meta.dirname, "pages/second.html");
const DOCK = path.resolve(import.meta.dirname, "extensions/dock");
const WINDOWS = path.resolve(import.meta.dirname, "extensions/windows");
const MAGENTA = "#ff00ff";
const CYAN = "#00ffff";
const PANEL = "#e8f5e9";
const TAB_PANEL = "#fce4ec";
const WEB_PAGE = "#fff59d";
const WEB_CARD = "#bbdefb";
const POPUP = "#fff3e0";
const CARD = "#ede7f6";
const PANE_PAGE = "#e0f7fa";
const TOOLBAR_PX = 70;
const PAUSE_MS = Number(process.env.EXTENSIONS_PAUSE_MS ?? 1000);

const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));

function near(a, b, slack = 6) {
  return [1, 3, 5].every((at) => Math.abs(parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16)) <= slack);
}

// The box covering every pixel of `color` below the toolbar, whose icons could share a few pixels of it, or null.
async function colorBox(term, color, top = TOOLBAR_PX, bottom = Infinity, left = 0) {
  const shot = readPng((await term.screenshot({ name: "find" })).path);
  let box = null;
  for (let y = top; y < Math.min(bottom, shot.height); y += 2) {
    for (let x = left; x < shot.width; x += 2) {
      if (!near(shot.hexAt(x, y), color)) continue;
      box = box
        ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) }
        : { x0: x, y0: y, x1: x, y1: y };
    }
  }
  return box && { ...box, cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, w: box.x1 - box.x0, h: box.y1 - box.y0 };
}

// Waits for a block of `color` big enough to be a page, not a few matching pixels of an icon.
function waitForColorBox(term, color, what, check = () => true, timeout = 15000, top = TOOLBAR_PX, bottom = Infinity, left = 0) {
  const small = top < TOOLBAR_PX;
  return until(async () => {
    const box = await colorBox(term, color, top, bottom, left);
    return box && (small || (box.w > 80 && box.h > 80)) && check(box) ? box : null;
  }, what, timeout);
}

function waitForNoColor(term, color, what, timeout = 15000) {
  return until(async () => {
    const box = await colorBox(term, color);
    return !box || box.w < 80 || box.h < 80;
  }, what, timeout);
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

// A local web page, so side panels and popup windows can show a real http origin.
function webServer() {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      `<!doctype html><title>web page</title><style>html,body{margin:0;height:100%;background:${request.url.includes("card") ? WEB_CARD : WEB_PAGE};font:20px sans-serif}</style><p>a web page at ${request.url}</p>`,
    );
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ url: (route) => `http://localhost:${server.address().port}${route}`, close: () => server.close() });
    });
  });
}

class Browser {
  constructor(launch, options = {}) {
    this.box = sandbox();
    this.socket = screenSocketPath();
    this.term = this.box.open(launch, [FIRST], { cols: 120, rows: 34, env: { PIXEL_SCREEN_SOCKET: this.socket }, ...options });
    this.screen = new Screen(this.socket);
  }

  async ready() {
    await expect(this.term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(this.term, { x: 0.5, y: 0.3 }, MAGENTA);
    const { padding } = await this.term.info();
    this.padding = padding;
    this.cdpPort = (await this.box.browsers())[0].cdpPort;
    await this.box.cli(["config", "set", "toolbar.extensions", "on"]);
  }

  async load(dir) {
    const out = await this.box.cli(["extensions", "load", dir]);
    const list = await this.box.cli(["extensions", "list", "--json"]);
    const name = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).name;
    const entry = JSON.parse(list).find((extension) => extension.name === name);
    return entry?.id ?? out;
  }

  async clickNode(text, button = "left") {
    const node = await this.screen.settledNode(text);
    await this.term.click({ x: this.padding + node.x + node.w / 2, y: this.padding + node.y + node.h / 2 }, { button });
    return node;
  }

  // Clicks an element of the page at `urlPrefix`, drawn with its top-left at `origin`.
  async clickInPage(urlPrefix, text, origin) {
    const rect = await until(() => evaluate(this.cdpPort, urlPrefix, rectByText(text)), `${JSON.stringify(text)} in ${urlPrefix}`);
    await this.term.click({ x: origin.x + (rect.x + rect.w / 2) * rect.dpr, y: origin.y + (rect.y + rect.h / 2) * rect.dpr });
  }

  pageText(urlPrefix) {
    return evaluate(this.cdpPort, urlPrefix, "document.body.innerText").then((text) => text ?? "");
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

test("the side panel opens from the action, follows tabs, has tab-specific panels, resizes and shows a web page's origin", async ({ launch }) => {
  const browser = new Browser(launch);
  const web = await webServer();
  const { term, screen } = browser;
  try {
    await browser.ready();
    const id = await browser.load(DOCK);
    const panelUrl = `chrome-extension://${id}/panel.html`;
    await screen.node("dock");
    await pause();

    await browser.clickNode("dock");
    let panel = await waitForColorBox(term, PANEL, "the side panel");
    const page = await colorBox(term, MAGENTA);
    expect(panel.x0).toBeGreaterThan(page.x1);
    await screen.node("Dock");
    await browser.waitForPageText(panelUrl, "first");
    await pause(PAUSE_MS * 2);

    await term.press("ctrl+t");
    await term.type(SECOND);
    await term.press("Enter");
    await waitForColor(term, { x: 0.2, y: 0.5 }, CYAN);
    await browser.waitForPageText(panelUrl, "second");
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(panelUrl, "Only this tab", { x: panel.x0, y: panel.y0 });
    await waitForColorBox(term, TAB_PANEL, "the tab-specific panel");
    await browser.waitForPageText(`chrome-extension://${id}/tab.html`, "only for: second");
    await pause(PAUSE_MS * 2);

    await browser.clickNode("first");
    await waitForColor(term, { x: 0.2, y: 0.5 }, MAGENTA);
    await waitForColorBox(term, PANEL, "the global panel on the first tab");
    await waitForNoColor(term, TAB_PANEL, "the tab-specific panel hidden");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("second");
    await waitForColorBox(term, TAB_PANEL, "the tab-specific panel back on the second tab");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("first");
    panel = await waitForColorBox(term, PANEL, "the global panel again");
    await pause();

    const before = panel.w;
    const grab = { x: panel.x0 - 6, y: panel.cy };
    await term.drag(grab, { x: grab.x - 250, y: grab.y }, { steps: 12 });
    panel = await waitForColorBox(term, PANEL, "a wider panel", (box) => box.w > before + 150);
    await pause(PAUSE_MS * 2);
    panel = await waitForColorBox(term, PANEL, "the resized panel");
    const wide = panel.w;

    await browser.clickNode("dock");
    await waitForNoColor(term, PANEL, "the action to close the panel");
    await pause();
    await browser.clickNode("dock");
    panel = await waitForColorBox(term, PANEL, "the panel to reopen at its new width", (box) => Math.abs(box.w - wide) < 8);
    await pause(PAUSE_MS * 2);

    await evaluate(browser.cdpPort, panelUrl, `document.getElementById("web").href = ${JSON.stringify(web.url("/panel"))}`);
    await browser.clickInPage(panelUrl, "Open web page", { x: panel.x0, y: panel.y0 });
    await waitForColorBox(term, WEB_PAGE, "the web page in the side panel");
    await screen.node(/^localhost/);
    await pause(PAUSE_MS * 2);

    await browser.clickNode("dock", "right");
    await screen.node("Close side panel");
    await pause();
    await browser.clickNode("Close side panel");
    await waitForNoColor(term, WEB_PAGE, "the menu item to close the panel");
    await pause();
    await browser.clickNode("dock", "right");
    await browser.clickNode("Open side panel");
    panel = await waitForColorBox(term, PANEL, "the menu item to open the panel", (box) => Math.abs(box.w - wide) < 8);
    await pause(PAUSE_MS * 2);

    await browser.clickNode("dock", "right");
    await browser.clickNode("Remove");
    await screen.node('Remove "Dock"?');
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Cancel");
    await screen.nodeGone('Remove "Dock"?');
    await pause();

    await term.click({ x: panel.x1 - 22, y: panel.y0 - 24 });
    await waitForNoColor(term, PANEL, "the header's close button to close the panel");
    await pause();

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
    const again = browser.box.open(launch, [FIRST], { cols: 120, rows: 34, env: { PIXEL_SCREEN_SOCKET: browser.socket } });
    await expect(again).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(again, { x: 0.2, y: 0.3 }, MAGENTA);
    await pause();
    const icon = await screen.settledNode("dock");
    await again.click({ x: browser.padding + icon.x + icon.w / 2, y: browser.padding + icon.y + icon.h / 2 });
    await waitForColorBox(again, PANEL, "the panel to open at the saved width in a new browser", (box) => Math.abs(box.w - wide) < 8);
    await pause(PAUSE_MS * 2);
  } finally {
    web.close();
    await browser.close();
  }
});

test("windows.create opens popup windows as cards with a title bar; prompts stay on top; window.open opens tabs", async ({ launch }) => {
  const browser = new Browser(launch);
  const web = await webServer();
  const { term, screen } = browser;
  try {
    await browser.ready();
    const id = await browser.load(WINDOWS);
    const popupUrl = `chrome-extension://${id}/popup.html`;
    const cardUrl = `chrome-extension://${id}/card.html`;
    await screen.node("win");
    await pause();

    const openPopup = async () => {
      await browser.clickNode("win");
      const box = await waitForColorBox(term, POPUP, "the Windows popup");
      await evaluate(browser.cdpPort, popupUrl, `chrome.storage.local.set({ web: ${JSON.stringify(web.url("/opened"))}, webcard: ${JSON.stringify(web.url("/card"))} })`);
      return box;
    };

    let popup = await openPopup();
    await pause();
    await browser.clickInPage(popupUrl, "Popup window", { x: popup.x0, y: popup.y0 });
    await waitForNoColor(term, POPUP, "the action popup to close");
    let card = await waitForColorBox(term, CARD, "the popup window card", (box) => box.w > 300);
    await screen.node("Windows card");
    await browser.waitForPageText(cardUrl, /popup window \d+/);
    await pause(PAUSE_MS * 2);

    await browser.clickNode("win", "right");
    await browser.clickNode("Remove");
    await screen.node('Remove "Windows"?');
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Cancel");
    await screen.nodeGone('Remove "Windows"?');
    await pause();

    await browser.clickInPage(cardUrl, "window.open", { x: card.x0, y: card.y0 });
    await screen.node(/^localhost:\d+\/opened$/);
    await waitForColorBox(term, WEB_PAGE, "the page window.open opened in a new tab");
    await waitForColorBox(term, CARD, "the card still open");
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(cardUrl, "Close", { x: card.x0, y: card.y0 });
    await waitForNoColor(term, CARD, "window.close() to close the card");
    await pause();

    popup = await openPopup();
    await pause();
    await browser.clickInPage(popupUrl, "Web popup window", { x: popup.x0, y: popup.y0 });
    card = await waitForColorBox(term, WEB_CARD, "the web page in a popup window");
    await screen.node(/^localhost/);
    await screen.node(":" + new URL(web.url("/")).port + "/card");
    await pause(PAUSE_MS * 2);
    await term.click({ x: card.x1 - 18, y: card.y0 - 22 });
    await waitForNoColor(term, WEB_CARD, "the card's close button to close it");
    await pause();

    popup = await openPopup();
    await browser.clickInPage(popupUrl, "Popup window", { x: popup.x0, y: popup.y0 });
    await waitForColorBox(term, CARD, "another popup window card");
    await pause();
    await term.press("Escape");
    await waitForNoColor(term, CARD, "Escape to close the focused card");
    await pause();

    popup = await openPopup();
    await pause();
    await browser.clickInPage(popupUrl, "window.open", { x: popup.x0, y: popup.y0 });
    await waitForNoColor(term, POPUP, "window.open to close the action popup");
    await until(async () => (await cdpTargets(browser.cdpPort)).filter((entry) => entry.url === web.url("/opened")).length === 2, "a second tab opened from the action popup");
    await pause(PAUSE_MS * 2);

    const events = await evaluate(browser.cdpPort, popupUrl.replace("popup.html", ""), "chrome.storage.local.get('events').then((value) => value.events)").catch(() => null);
    if (events) {
      expect(events.some((line) => / popup$/.test(line))).toBe(true);
      expect(events.some((line) => /^removed /.test(line))).toBe(true);
    }
  } finally {
    web.close();
    await browser.close();
  }
});

function installed(program) {
  try {
    execFileSync("sh", ["-c", `command -v ${program}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const tmuxTest = installed("tmux") ? test : test.skip;

tmuxTest("windows.create opens a new terminal pane, and windows.remove closes only panes extensions opened", async ({ launch }) => {
  const box = sandbox();
  const socket = `tb-ext-c-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const bin = path.join(box.dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "terminal-browser"), `#!/bin/sh\nexec node '${CLI}' "$@"\n`, { mode: 0o755 });
  const tmux = (...args) => execFileSync("tmux", ["-L", socket, ...args], { encoding: "utf8" }).trim();
  const panes = () => tmux("list-panes", "-F", "#{pane_id}").split("\n");
  const term = box.run(launch, ["tmux", "-L", socket, "-f", "/dev/null", "new-session", "bash", "--noprofile", "--norc"], {
    cols: 160,
    rows: 40,
    cwd: path.dirname(FIRST),
    timeout: 60000,
    env: { PATH: `${bin}:${process.env.PATH}`, PS1: "pages $ ", BASH_SILENCE_DEPRECATION_WARNING: "1" },
  });
  try {
    await expect(term).toHaveText("pages $");
    await term.type("terminal-browser open first.html");
    await term.press("Enter");
    await expect(term).toHaveText("passthrough");
    await term.press("Enter");
    await waitForColor(term, { x: 0.5, y: 0.3 }, MAGENTA, 60000);
    await box.cli(["config", "set", "toolbar.extensions", "on"]);
    await box.cli(["extensions", "load", WINDOWS]);
    const id = JSON.parse(await box.cli(["extensions", "list", "--json"])).find((entry) => entry.name === "Windows").id;
    const cdpPort = (await box.browsers())[0].cdpPort;
    const badge = await waitForColorBox(term, "#6a1b9a", "the Windows toolbar icon", () => true, 15000, 0, TOOLBAR_PX);
    await pause();

    await term.click({ x: badge.cx, y: badge.cy });
    const popup = await waitForColorBox(term, POPUP, "the Windows popup");
    await pause();
    const click = async (url, text, origin) => {
      const rect = await until(() => evaluate(cdpPort, url, rectByText(text)), `${text} in ${url}`);
      await term.click({ x: origin.x + (rect.x + rect.w / 2) * rect.dpr, y: origin.y + (rect.y + rect.h / 2) * rect.dpr });
    };
    await click(`chrome-extension://${id}/popup.html`, "New window", { x: popup.x0, y: popup.y0 });
    const windowUrl = `chrome-extension://${id}/window.html`;
    await until(() => panes().length === 2, "a second tmux pane", 30000);
    const { width } = readPng((await term.screenshot({ name: "size" })).path);
    // Under tmux, testingterm draws every pane's browser from one image, so only the right half is looked at.
    const pane = await waitForColorBox(term, PANE_PAGE, "the new window in the right pane", () => true, 30000, TOOLBAR_PX, Infinity, Math.round(width * 0.52));
    await until(async () => /normal window \d+/.test(await evaluate(cdpPort, windowUrl, "document.body.innerText")), "the pane to know its window id");
    await pause(PAUSE_MS * 2);

    await click(windowUrl, "Close the first window", { x: pane.x0, y: pane.y0 });
    await until(async () => (await evaluate(cdpPort, windowUrl, "document.getElementById('error').textContent")).includes("cannot close"), "windows.remove to refuse the user's pane");
    expect(panes().length).toBe(2);
    await pause(PAUSE_MS * 3);

    await click(windowUrl, "Close this window", { x: pane.x0, y: pane.y0 });
    await until(() => panes().length === 1, "windows.remove to close the pane the extension opened", 15000);
    await waitForColor(term, { x: 0.5, y: 0.3 }, MAGENTA);
    await pause(PAUSE_MS * 2);
  } finally {
    try {
      tmux("kill-server");
    } catch {}
    await box.cleanup();
  }
});
