import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng, waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { sandbox, until } from "./harness.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const RELAY = path.resolve(import.meta.dirname, "extensions/relay");
const MAGENTA = "#ff00ff";
const PANEL = "#d7ccc8";
const AUTH = "#ffe0b2";
const WINDOW = "#c5cae9";
const TOOLBAR_PX = 70;
const PAUSE_MS = Number(process.env.EXTENSIONS_PAUSE_MS ?? 1000);

const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));

function near(a, b, slack = 6) {
  return [1, 3, 5].every((at) => Math.abs(parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16)) <= slack);
}

async function colorBox(term, color, top = TOOLBAR_PX) {
  const shot = readPng((await term.screenshot({ name: "find" })).path);
  let box = null;
  for (let y = top; y < shot.height; y += 2) {
    for (let x = 0; x < shot.width; x += 2) {
      if (!near(shot.hexAt(x, y), color)) continue;
      box = box
        ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) }
        : { x0: x, y0: y, x1: x, y1: y };
    }
  }
  return box && { ...box, w: box.x1 - box.x0, h: box.y1 - box.y0 };
}

function waitForColorBox(term, color, what, timeout = 15000) {
  return until(async () => {
    const box = await colorBox(term, color);
    return box && box.w > 80 && box.h > 80 ? box : null;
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

// A stand-in sign-in provider: /auth asks the user, /silent redirects straight back.
function authServer() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const redirect = url.searchParams.get("redirect") ?? "";
    if (url.pathname === "/silent") {
      response.writeHead(302, { location: `${redirect}?code=silent-7` });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      `<!doctype html><title>Sign in</title><style>html,body{margin:0;height:100%;background:${AUTH};font:20px sans-serif}a{display:block;margin:24px;padding:12px;background:#e65100;color:#fff;text-align:center;text-decoration:none;border-radius:6px}</style><p style="margin:24px">Let Relay see your account?</p><a href="${redirect}?code=42">Allow</a><a href="#" onclick="window.close()">Cancel</a>`,
    );
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ origin: `http://localhost:${server.address().port}`, close: () => server.close() }));
  });
}

class Browser {
  constructor(launch) {
    this.box = sandbox();
    this.socket = screenSocketPath();
    this.term = this.box.open(launch, [FIRST], { cols: 120, rows: 34, env: { PIXEL_SCREEN_SOCKET: this.socket } });
    this.screen = new Screen(this.socket);
  }

  async ready() {
    await expect(this.term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(this.term, { x: 0.5, y: 0.3 }, MAGENTA);
    this.padding = (await this.term.info()).padding;
    this.cdpPort = (await this.box.browsers())[0].cdpPort;
    await this.box.cli(["config", "set", "toolbar.extensions", "on"]);
  }

  async load(dir) {
    await this.box.cli(["extensions", "load", dir]);
    const name = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).name;
    return JSON.parse(await this.box.cli(["extensions", "list", "--json"])).find((extension) => extension.name === name).id;
  }

  async clickNode(text) {
    const node = await this.screen.settledNode(text);
    await this.term.click({ x: this.padding + node.x + node.w / 2, y: this.padding + node.y + node.h / 2 });
  }

  async clickInPage(urlPrefix, text, origin) {
    const rect = await until(() => evaluate(this.cdpPort, urlPrefix, rectByText(text)), `${JSON.stringify(text)} in ${urlPrefix}`);
    await this.term.click({ x: origin.x + (rect.x + rect.w / 2) * rect.dpr, y: origin.y + (rect.y + rect.h / 2) * rect.dpr });
  }

  waitForPageText(urlPrefix, wanted, timeout = 15000) {
    return until(async () => {
      const text = (await evaluate(this.cdpPort, urlPrefix, "document.body.innerText").catch(() => "")) ?? "";
      return (typeof wanted === "string" ? text.includes(wanted) : wanted.test(text)) && text;
    }, `${JSON.stringify(String(wanted))} on ${urlPrefix}`, timeout);
  }

  async close() {
    this.screen.close();
    await this.box.cleanup();
    fs.rmSync(path.dirname(this.socket), { recursive: true, force: true });
  }
}

test("the _execute_action shortcut opens the side panel, and getContexts reports the side panel and popup windows", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    const id = await browser.load(RELAY);
    const panelUrl = `chrome-extension://${id}/panel.html`;
    await screen.node("auth");
    await pause();

    await term.press("alt+shift+k");
    const panel = await waitForColorBox(term, PANEL, "the shortcut to open the side panel");
    expect(panel.x0).toBeGreaterThan((await colorBox(term, MAGENTA)).x1);
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(panelUrl, "Contexts", { x: panel.x0, y: panel.y0 });
    await browser.waitForPageText(panelUrl, "contexts: BACKGROUND,SIDE_PANEL");
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(panelUrl, "Popup window", { x: panel.x0, y: panel.y0 });
    await waitForColorBox(term, WINDOW, "the popup window card");
    await screen.node("Relay window");
    await pause(PAUSE_MS * 2);
    await browser.clickInPage(panelUrl, "Contexts", { x: panel.x0, y: panel.y0 });
    await browser.waitForPageText(panelUrl, "contexts: BACKGROUND,SIDE_PANEL,TAB");
    await pause(PAUSE_MS * 2);

    await term.press("Escape");
    await waitForNoColor(term, WINDOW, "Esc to close the popup window");
    await pause();
    await term.press("alt+shift+k");
    await waitForNoColor(term, PANEL, "the shortcut to close the side panel again");
    await pause();
  } finally {
    await browser.close();
  }
});

test("identity.launchWebAuthFlow signs in through an auth popup window, rejects when it's closed, and runs silently", async ({ launch }) => {
  const browser = new Browser(launch);
  const auth = await authServer();
  const { term, screen } = browser;
  try {
    await browser.ready();
    const id = await browser.load(RELAY);
    const panelUrl = `chrome-extension://${id}/panel.html`;
    await browser.clickNode("auth");
    const panel = await waitForColorBox(term, PANEL, "the side panel");
    await evaluate(browser.cdpPort, panelUrl, `chrome.storage.local.set({ auth: ${JSON.stringify(auth.origin)} })`);
    await pause();

    await browser.clickInPage(panelUrl, "Sign in", { x: panel.x0, y: panel.y0 });
    const card = await waitForColorBox(term, AUTH, "the auth popup window");
    await screen.node(/^localhost/);
    await pause(PAUSE_MS * 2);
    await browser.clickInPage(`${auth.origin}/auth`, "Allow", { x: card.x0, y: card.y0 });
    await waitForNoColor(term, AUTH, "the auth window to close after the redirect");
    await browser.waitForPageText(panelUrl, `signed in: https://${id}.chromiumapp.org/done?code=42`);
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(panelUrl, "Sign in", { x: panel.x0, y: panel.y0 });
    await waitForColorBox(term, AUTH, "the auth popup window again");
    await pause();
    await term.press("Escape");
    await waitForNoColor(term, AUTH, "Esc to close the auth window");
    await browser.waitForPageText(panelUrl, "error: The user did not approve access.");
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(panelUrl, "Sign in", { x: panel.x0, y: panel.y0 });
    await browser.waitForPageText(panelUrl, "waiting");
    const again = await waitForColorBox(term, AUTH, "the auth popup window a third time");
    await pause();
    await browser.clickInPage(`${auth.origin}/auth`, "Cancel", { x: again.x0, y: again.y0 });
    await waitForNoColor(term, AUTH, "the page's window.close() to close the auth window");
    await browser.waitForPageText(panelUrl, "error: The user did not approve access.");
    await pause(PAUSE_MS * 2);

    await browser.clickInPage(panelUrl, "Silent sign in", { x: panel.x0, y: panel.y0 });
    await browser.waitForPageText(panelUrl, `signed in: https://${id}.chromiumapp.org/done?code=silent-7`);
    expect(await colorBox(term, AUTH)).toBe(null);
    await pause(PAUSE_MS * 2);
  } finally {
    auth.close();
    await browser.close();
  }
});
