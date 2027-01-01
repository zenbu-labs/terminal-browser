import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { CLI, MAC, sandbox, until } from "./harness.mjs";
import { colorBox } from "./color-box.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const STAMP = path.resolve(import.meta.dirname, "extensions/stamp");
const COUNTER = path.resolve(import.meta.dirname, "extensions/counter");
const MAGENTA = "#ff00ff";
const STAMPED = "#00c853";
const STAMP_ICON = "#ffa000";
const POPUP = "#fff8e1";
const GROW = "#00bcd4";
const CLOSE = "#e91e63";
const GROWN_ROW = "#3f51b5";
const MORE_BUTTON = { col: 98, row: 0 };
const PALETTE_KEY = MAC ? "cmd+p" : "ctrl+k";
const BANNER = { x: 0.5, y: 0.9 };
const PAUSE_MS = Number(process.env.EXTENSIONS_PAUSE_MS ?? 900);

const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));

function waitForColorBox(term, color, what, check = () => true, timeout = 15000) {
  return until(async () => {
    const box = await colorBox(term, color);
    return box && check(box) ? box : null;
  }, what, timeout);
}

function waitForNoColor(term, color, what, timeout = 15000) {
  return until(async () => !(await colorBox(term, color)), what, timeout);
}

async function cdpTargets(cdpUrl) {
  const response = await fetch(`${cdpUrl}/json/list`);
  return response.json();
}

async function evaluate(cdpUrl, urlPrefix, expression) {
  const target = await until(
    async () => (await cdpTargets(cdpUrl)).find((entry) => entry.url.startsWith(urlPrefix) && entry.webSocketDebuggerUrl),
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
  const aria = text.startsWith("aria:");
  return `(() => {
    const wanted = ${JSON.stringify(aria ? text.slice(5) : text)};
    const all = [...document.querySelectorAll("body *")].filter((element) => {
      const own = (${aria ? 'element.getAttribute("aria-label")' : "element.textContent"} || "").trim();
      const box = element.getBoundingClientRect();
      return own === wanted && box.width > 0 && box.height > 0;
    });
    const smallest = all.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height)[0];
    if (!smallest) return null;
    smallest.scrollIntoView({ block: "nearest" });
    const box = smallest.getBoundingClientRect();
    return { x: box.x, y: box.y, w: box.width, h: box.height, dpr: devicePixelRatio, viewport: innerHeight };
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
    this.page = { x: magenta.x0, y: magenta.y0 };
    this.cdpUrl = await this.box.cdpUrl();
    this.page.bottom = this.page.y + (await evaluate(this.cdpUrl, "file://", "innerHeight * devicePixelRatio"));
  }

  cli(args) {
    return this.box.cli(["extensions", ...args]);
  }

  async clickNode(text) {
    const node = await this.screen.settledNode(text);
    await this.term.click({ x: this.padding + node.x + node.w / 2, y: this.padding + node.y + node.h / 2 });
    return node;
  }

  async hoverNode(text) {
    const node = await this.screen.settledNode(text);
    await this.term.move({ x: this.padding + node.x + node.w / 2, y: this.padding + node.y + node.h / 2 });
  }

  async clickInPage(urlPrefix, text, origin = this.page, button = "left") {
    const rect = await until(() => evaluate(this.cdpUrl, urlPrefix, rectByText(text)), `${JSON.stringify(text)} in ${urlPrefix}`);
    await this.term.click({ x: origin.x + (rect.x + rect.w / 2) * rect.dpr, y: (origin.bottom ? origin.bottom - rect.viewport * rect.dpr : origin.y) + (rect.y + rect.h / 2) * rect.dpr }, { button });
  }

  pageText(urlPrefix) {
    return evaluate(this.cdpUrl, urlPrefix, "document.body.innerText").then((text) => text ?? "");
  }

  waitForPageText(urlPrefix, wanted, timeout = 15000) {
    return until(async () => {
      const text = await this.pageText(urlPrefix).catch(() => "");
      return (typeof wanted === "string" ? text.includes(wanted) : wanted.test(text)) && text;
    }, `${JSON.stringify(String(wanted))} on ${urlPrefix}`, timeout);
  }

  async openMoreMenu() {
    await this.term.click(MORE_BUTTON);
    await this.screen.node("Extensions");
    await pause(400);
  }

  async close() {
    this.screen.close();
    await this.box.cleanup();
    fs.rmSync(path.dirname(this.socket), { recursive: true, force: true });
  }
}

test("the extensions page loads, turns off, shows and removes an unpacked extension", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await pause();
    await term.press(PALETTE_KEY);
    await term.type("Extens");
    await pause();
    await term.press("Enter");
    await expect(term).toHaveTitle(/^Extensions$/);
    const page = "terminal-browser://extensions";
    await browser.waitForPageText(page, "No extensions installed");
    await pause();

    await browser.clickInPage(page, "aria:Developer mode");
    await browser.waitForPageText(page, "Load unpacked");
    await pause();
    await browser.clickInPage(page, "Load unpacked");
    await pause();
    await term.type(`${path.dirname(STAMP)}/st`);
    await pause();
    await term.press("Tab");
    await until(
      () => evaluate(browser.cdpUrl, page, "document.activeElement && document.activeElement.value"),
      "Tab to complete the path",
    ).then((value) => expect(value).toBe(`${STAMP}/`));
    await pause();
    await term.press("Enter");
    await browser.waitForPageText(page, "Stamp");
    await browser.waitForPageText(page, "1 error");
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(page, "aria:Developer mode");
    await until(async () => !(await browser.pageText(page)).includes("1 error"), "errors hidden outside Developer mode");
    await pause();

    await browser.clickInPage(page, "aria:Stamp");
    await until(async () => (await browser.cli(["list", "--json"])).includes('"enabled": false'), "Stamp turned off");
    await pause();
    await browser.clickInPage(page, "aria:Stamp");
    await until(async () => (await browser.cli(["list", "--json"])).includes('"enabled": true'), "Stamp turned back on");
    await pause();

    await browser.clickInPage(page, "Details");
    await browser.waitForPageText(page, "Stamps pages and shows a popup.");
    await browser.waitForPageText(page, /Read and change all your data/);
    await pause(PAUSE_MS * 2);
    await browser.clickInPage(page, "Remove extension");
    await pause();
    await browser.clickInPage(page, "Confirm");
    await browser.waitForPageText(page, "No extensions installed");
    expect(await browser.cli(["list"])).toContain("no extensions installed");
    await pause();

    await term.press("ctrl+t");
    await term.type("chrome://extensions");
    await pause();
    await term.press("Enter");
    await until(async () => (await cdpTargets(browser.cdpUrl)).filter((entry) => entry.url.startsWith(page)).length > 0, "chrome://extensions to open the extensions page");
    await expect(term).toHaveTitle(/^Extensions$/);
    await screen.waitForText("Extensions");
    await pause();
  } finally {
    await browser.close();
  }
});

test("the … menu lists extensions with badges and runs their actions", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.cli(["load", STAMP]);
    await browser.cli(["load", COUNTER]);
    await pause();
    await term.press("ctrl+r");
    await waitForColor(term, BANNER, STAMPED);
    await pause();

    await browser.openMoreMenu();
    await browser.hoverNode("Extensions");
    await screen.node("Stamp");
    await screen.node("7");
    await screen.node("Manage extensions");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Counter");
    await screen.nodeGone("Manage extensions");
    await pause();

    await browser.openMoreMenu();
    await browser.hoverNode("Extensions");
    await screen.node("1");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Counter");
    await pause();
    await browser.openMoreMenu();
    await browser.hoverNode("Extensions");
    await screen.node("2");
    await pause(PAUSE_MS * 2);

    await browser.clickNode("Stamp");
    await waitForColorBox(term, GROW, "the Stamp popup");
    await pause(PAUSE_MS * 2);
    await term.press("Escape");
    await waitForNoColor(term, POPUP, "the popup to close");
    await pause();

    await browser.openMoreMenu();
    await browser.hoverNode("Extensions");
    await pause();
    await browser.clickNode("Manage extensions");
    await expect(term).toHaveTitle(/^Extensions$/);
    await browser.waitForPageText("terminal-browser://extensions", "Counter");
    await pause();
  } finally {
    await browser.close();
  }
});

test("Extension store in the … menu opens the Chrome Web Store in a new tab", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.openMoreMenu();
    await browser.hoverNode("Extensions");
    await screen.node("Manage extensions");
    await browser.clickNode("Extension store");
    await expect(term).toHaveTitle(/Chrome Web Store/, { timeout: 30000 });
    const urls = (await cdpTargets(browser.cdpUrl)).map((entry) => entry.url);
    expect(urls.some((url) => url.startsWith("https://chromewebstore.google.com/"))).toBe(true);
    expect(urls.some((url) => url.startsWith("file://") && url.endsWith("/first.html"))).toBe(true);
    await pause();
  } finally {
    await browser.close();
  }
});

test("the action popup sits under its icon, grows with its content and closes", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term } = browser;
  try {
    await browser.ready();
    await browser.box.cli(["config", "set", "toolbar.extensions", "on"]);
    await browser.cli(["load", STAMP]);
    await browser.screen.node("7");
    await pause();

    const openPopup = async () => {
      await browser.clickNode("7");
      return waitForColorBox(term, GROW, "the Stamp popup");
    };

    let grow = await openPopup();
    const id = (await browser.cli(["list", "--json"])).match(/"id": "(\w+)"/)[1];
    await until(
      () => evaluate(browser.cdpUrl, `chrome-extension://${id}/popup.html`, 'document.getElementById("title").textContent'),
      "the popup to read the page title through chrome.scripting",
    ).then((title) => expect(title).toBe("1 alarm, page: first"));
    const before = await colorBox(term, POPUP);
    const badge = await browser.screen.node("7");
    expect(Math.abs(before.x1 - (browser.padding + badge.x + badge.w))).toBeLessThan(40);
    await pause(PAUSE_MS * 2);
    await term.click({ x: grow.cx, y: grow.cy });
    const grown = await waitForColorBox(term, GROWN_ROW, "rows added by Grow", (box) => box.h > 100);
    const after = await waitForColorBox(term, POPUP, "the popup to grow", (box) => box.h > before.h && box.w > before.w);
    expect(grown.y1).toBeLessThan(after.y1 + 4);
    await pause(PAUSE_MS * 2);

    await term.press("Escape");
    await waitForNoColor(term, POPUP, "Escape to close the popup");
    await pause();

    await openPopup();
    await pause();
    await term.click({ x: browser.page.x + 100, y: browser.page.y + 700 });
    await waitForNoColor(term, POPUP, "a click outside to close the popup");
    await pause();

    await openPopup();
    await pause();
    await browser.clickNode("7");
    await waitForNoColor(term, POPUP, "a second click on the icon to close the popup");
    await pause();
    expect(await colorBox(term, POPUP)).toBe(null);

    await openPopup();
    await pause();
    const close = await waitForColorBox(term, CLOSE, "the popup's Close button");
    await term.click({ x: close.cx, y: close.cy });
    await waitForNoColor(term, POPUP, "window.close() to close the popup");
    await pause();

    await browser.cli(["unpin", id]);
    await browser.screen.nodeGone("7");
    await browser.openMoreMenu();
    await browser.hoverNode("Extensions");
    await browser.clickNode("Stamp");
    await waitForColorBox(term, POPUP, "the popup of an unpinned extension");
    await pause();
    await term.press("Escape");
    await waitForNoColor(term, POPUP, "Escape to close the unpinned extension's popup");
    await browser.screen.nodeGone("7");
  } finally {
    await browser.close();
  }
});

test("toolbar icons pin and unpin, have a right-click menu and ask before removing", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.cli(["load", STAMP]);
    await browser.cli(["load", COUNTER]);
    await pause();

    await browser.openMoreMenu();
    await browser.clickNode("Settings");
    await pause();
    await browser.clickNode("Browser UI");
    await screen.waitForText("Scrollable tabs");
    await pause();
    const label = await until(async () => {
      await term.wheel(5, { col: 60, row: 15 });
      await pause(150);
      const footer = screen.latest.nodes.find((node) => node.text === "Configure with agent");
      return screen.latest.nodes.find(
        (node) => node.text === "Show extensions in toolbar" && footer && node.y + node.h <= footer.y + footer.h,
      );
    }, "the toolbar extensions setting after scrolling");
    await pause();
    const switchX = browser.padding + label.x + label.w + label.h * 2.95;
    await term.click({ x: switchX, y: browser.padding + label.y + label.h / 2 });
    await screen.node("7");
    await pause();
    await term.press("Escape");
    await screen.waitForGone("Show extensions in toolbar");
    await pause();

    const stamp = await waitForColorBox(term, STAMP_ICON, "the Stamp icon");
    await term.click({ x: stamp.cx - stamp.w * 1.7, y: stamp.cy }, { button: "right" });
    await screen.node("Unpin");
    await pause();
    await browser.clickNode("Unpin");
    await until(async () => (await browser.cli(["list", "--json"])).match(/"pinned": false/), "Counter unpinned");
    await pause();

    await browser.openMoreMenu();
    await browser.hoverNode("Extensions");
    await screen.node("Counter");
    await screen.node("Manage extensions");
    await pause();
    await term.press("Escape");
    await screen.nodeGone("Counter");
    await pause();

    const badge = await screen.node("7");
    await term.click({ x: browser.padding + badge.x - 10, y: browser.padding + badge.y - 10 }, { button: "right" });
    await screen.node("Unpin");
    await screen.node("Options");
    await screen.node("Manage extension");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Remove");
    await screen.node("Remove \"Stamp\"?");
    await term.press("Enter");
    await pause(200);
    await screen.node("Remove \"Stamp\"?");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Cancel");
    await screen.nodeGone("Remove \"Stamp\"?");
    await pause();

    await term.click({ x: browser.padding + badge.x - 10, y: browser.padding + badge.y - 10 }, { button: "right" });
    await browser.clickNode("Remove");
    await screen.node("Remove \"Stamp\"?");
    await pause(PAUSE_MS);
    await browser.clickNode("Remove");
    await screen.nodeGone("7");
    await until(async () => !(await browser.cli(["list"])).includes("Stamp"), "Stamp removed");
    await pause();
  } finally {
    await browser.close();
  }
});

test("with no tabs open, the new tab card makes way for an extension icon's menu", async ({ launch }) => {
  const setup = new Browser(launch);
  await setup.ready();
  await setup.box.cli(["config", "set", "toolbar.extensions", "on"]);
  await setup.cli(["load", STAMP]);
  await setup.screen.node("7");
  await setup.term.press("ctrl+q");
  await expect(setup.term).toHaveExited();
  setup.screen.close();

  const socket = screenSocketPath();
  const term = setup.box.open(launch, [], { env: { PIXEL_SCREEN_SOCKET: socket } });
  const screen = new Screen(socket);
  const card = "first";
  try {
    await screen.node(card, 20000);
    const stamp = await waitForColorBox(term, STAMP_ICON, "the Stamp icon");
    const icon = { x: stamp.cx, y: stamp.cy };
    await pause();

    await term.click(icon, { button: "right" });
    await screen.node("Unpin");
    await screen.nodeGone(card);
    await pause();
    await term.press("Escape");
    await screen.nodeGone("Unpin");
    await screen.node(card);
    await pause();

    await term.type("zz");
    await screen.nodeGone(card);
  } finally {
    screen.close();
    fs.rmSync(path.dirname(socket), { recursive: true, force: true });
    await setup.close();
  }
});

test("terminal-browser extensions lists, loads, turns off, pins and removes", async ({ launch }) => {
  const box = sandbox();
  const bin = path.join(box.dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "terminal-browser"), `#!/bin/sh\nexec node ${JSON.stringify(CLI)} "$@"\n`, { mode: 0o755 });
  const shell = box.run(launch, ["bash", "--norc", "--noprofile"], {
    cols: 110,
    rows: 32,
    env: { PATH: `${bin}:${process.env.PATH}`, PS1: "$ ", TERM: "xterm-256color", BASH_SILENCE_DEPRECATION_WARNING: "1" },
  });
  const run = async (command, wanted) => {
    await shell.type(command);
    await pause(400);
    await shell.press("Enter");
    if (wanted) await expect(shell).toHaveText(wanted, { timeout: 30000 });
    await pause();
  };
  try {
    await expect(shell).toHaveText("$", { timeout: 20000 });
    await run("cd " + path.dirname(STAMP));
    await run("terminal-browser extensions list", "no extensions installed");
    await run("terminal-browser extensions load ./stamp", /loaded Stamp 1\.0\.0 \(\w{32}\)/);
    await run("terminal-browser extensions load ./counter", /loaded Counter 2\.1\.0/);
    await run("terminal-browser extensions list", /Counter\s+2\.1\.0\s+enabled\s+yes/);
    const id = (await box.cli(["extensions", "list", "--json"])).match(/"id": "(\w+)",\s+"name": "Counter"/)[1];
    await run(`terminal-browser extensions disable ${id}`, "disabled Counter");
    await run(`terminal-browser extensions unpin ${id}`, "unpinned Counter");
    await run("terminal-browser extensions list", /Counter\s+2\.1\.0\s+disabled\s+no/);
    await run(`terminal-browser extensions remove ${id}`, "Remove Counter? [y/N]");
    await run("y", "removed Counter");
    await run("terminal-browser extensions list --json", /"name": "Stamp"/);
    const stamp = (await box.cli(["extensions", "list", "--json"])).match(/"id": "(\w+)"/)[1];
    await run(`terminal-browser extensions remove ${stamp} < /dev/null`, "Pass --yes to confirm");
    await run(`terminal-browser extensions remove ${stamp} --yes < /dev/null`, "removed Stamp");
    await run("terminal-browser extensions frobnicate", "unknown extensions command frobnicate");
    await pause();
  } finally {
    await box.cleanup();
  }
});

test("content scripts change pages and unpacked extensions reload when their files change", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term } = browser;
  try {
    await browser.ready();
    const copy = path.join(browser.box.dir, "stamp");
    fs.cpSync(STAMP, copy, { recursive: true });
    await pause();
    await waitForNoColor(term, STAMPED, "a page without the stamp");
    await browser.cli(["load", copy]);
    await pause();
    await term.press("ctrl+r");
    await waitForColor(term, BANNER, STAMPED);
    await pause(PAUSE_MS * 2);

    const script = path.join(copy, "content.js");
    fs.writeFileSync(script, fs.readFileSync(script, "utf8").replace("#00c853", "#2962ff").replace("STAMPED BY EXTENSION", "RELOADED STAMP"));
    await until(async () => {
      await pause(700);
      await term.press("ctrl+r");
      await pause(700);
      const box = await colorBox(term, "#2962ff");
      return box && box.w > 500;
    }, "the edited content script after a reload", 20000);
    await pause(PAUSE_MS * 2);
  } finally {
    await browser.close();
  }
});
