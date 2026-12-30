import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { CLI, MAC, sandbox, until } from "./harness.mjs";
import { colorBox } from "./color-box.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const COUNTER = path.resolve(import.meta.dirname, "extensions/counter");
const STORE_SWITCHER = path.resolve(import.meta.dirname, "extensions/webstore-attacker");
const KIT = path.resolve(import.meta.dirname, "extensions/kit");
const CLOSER = path.resolve(import.meta.dirname, "extensions/closer/closer.html");
const ECHO_HOST = path.resolve(import.meta.dirname, "extensions/echo-host/host.mjs");
const HOST_NAME = "com.terminal_browser.echo";
const NEW_TAB_KEY = MAC ? "cmd+t" : "ctrl+t";
const MAGENTA = "#ff00ff";
const KIT_TEAL = "#0f4c5c";
const KIT_LOG = "#08323d";
const CLOSER_PURPLE = "#6a4c93";
const PAUSE_MS = Number(process.env.EXTENSIONS_PAUSE_MS ?? 1000);

const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));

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
      const box = element.getBoundingClientRect();
      const own = (${aria ? 'element.getAttribute("aria-label")' : "element.textContent"} || "").trim();
      return own === wanted && box.width > 0 && box.height > 0;
    });
    const smallest = all.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height)[0];
    if (!smallest) return null;
    const box = smallest.getBoundingClientRect();
    return { x: box.x, y: box.y, w: box.width, h: box.height, dpr: devicePixelRatio };
  })()`;
}

async function requestError(cdpUrl, urlPrefix, url) {
  const target = (await cdpTargets(cdpUrl)).find((entry) => entry.url.startsWith(urlPrefix));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));
  try {
    return await new Promise((resolve) => {
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.method === "Network.loadingFailed") resolve(message.params.errorText);
        if (message.method === "Network.loadingFinished") resolve("ok");
      };
      socket.send(JSON.stringify({ id: 1, method: "Network.enable" }));
      socket.send(JSON.stringify({ id: 2, method: "Runtime.evaluate", params: { expression: `fetch(${JSON.stringify(url)}, { mode: "no-cors" }).catch(() => {})` } }));
      setTimeout(() => resolve("timeout"), 10000);
    });
  } finally {
    socket.close();
  }
}

function registerEchoHost(dir, id) {
  const launcher = path.join(dir, "echo-host.sh");
  fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${ECHO_HOST}" "$@"\n`, { mode: 0o755 });
  const manifest = {
    name: HOST_NAME,
    description: "Echo host for the extensions e2e tests",
    path: launcher,
    type: "stdio",
    allowed_origins: [`chrome-extension://${id}/`],
  };
  fs.writeFileSync(path.join(dir, `${HOST_NAME}.json`), JSON.stringify(manifest, null, 2));
}

class Browser {
  constructor(launch, args = [FIRST]) {
    this.hostDir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-native-hosts-"));
    this.box = sandbox({
      TERMINAL_BROWSER_NATIVE_MESSAGING_HOSTS: this.hostDir,
      TERMINAL_BROWSER_NOTIFICATIONS: process.env.E_NOTIFICATIONS ?? "toast",
      PIXEL_SILENT_SPEECH: "1",
    });
    this.socket = screenSocketPath();
    this.term = this.box.open(launch, args, { env: { PIXEL_SCREEN_SOCKET: this.socket } });
    this.screen = new Screen(this.socket);
  }

  async ready(title = /^first$/, color = MAGENTA) {
    await expect(this.term).toHaveTitle(title, { timeout: 60000 });
    await waitForColor(this.term, { x: 0.5, y: 0.5 }, color);
    const { padding } = await this.term.info();
    this.padding = padding;
    this.cdpUrl = await this.box.cdpUrl();
  }

  cli(args) {
    return this.box.cli(["extensions", ...args]);
  }

  async loadKit() {
    await this.cli(["load", KIT]);
    this.kitId = (await this.cli(["list", "--json"])).match(/"id": "(\w+)"/)[1];
    this.newTab = `chrome-extension://${this.kitId}/newtab.html`;
    registerEchoHost(this.hostDir, this.kitId);
  }

  async clickInPage(urlPrefix, text, color) {
    const rect = await until(() => evaluate(this.cdpUrl, urlPrefix, rectByText(text)), `${JSON.stringify(text)} in ${urlPrefix}`);
    const page = await until(() => colorBox(this.term, color), `the page coloured ${color}`);
    await this.term.click({ x: page.x0 + (rect.x + rect.w / 2) * rect.dpr, y: page.y0 + (rect.y + rect.h / 2) * rect.dpr });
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

  async clickNode(text) {
    const node = await this.screen.settledNode(text);
    await this.term.click({ x: this.padding + node.x + node.w / 2, y: this.padding + node.y + node.h / 2 });
    return node;
  }

  async typeUrl(url) {
    await this.term.press("ctrl+l");
    await pause(400);
    await this.term.type(url);
    await pause();
    await this.term.press("Enter");
  }

  async close() {
    this.screen.close();
    await this.box.cleanup();
    fs.rmSync(path.dirname(this.socket), { recursive: true, force: true });
    fs.rmSync(this.hostDir, { recursive: true, force: true });
  }
}

test("Cmd+T opens the extension's new tab page with an empty address bar", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await pause();
    await browser.loadKit();
    await pause();
    await term.press(NEW_TAB_KEY);
    await expect(term).toHaveTitle(/^Kit new tab$/);
    await waitForColor(term, { x: 0.5, y: 0.65 }, KIT_LOG);
    await browser.waitForPageText(browser.newTab, "Kit new tab");
    await screen.waitForText("Kit new tab");
    await pause(PAUSE_MS * 2);

    const tabUrl = await evaluate(browser.cdpUrl, browser.newTab, "chrome.tabs.getCurrent().then((tab) => tab.url)");
    expect(tabUrl).toBe("chrome://newtab/");
    expect(screen.latest.text).not.toContain(browser.kitId);
    expect(screen.latest.text).not.toContain("newtab");
    expect(screen.latest.text).not.toContain("about:blank");

    await browser.typeUrl(FIRST);
    await waitForColor(term, { x: 0.5, y: 0.3 }, MAGENTA);
    await pause();
    await browser.typeUrl("chrome://newtab");
    await waitForColor(term, { x: 0.5, y: 0.65 }, KIT_LOG);
    await until(
      async () => (await evaluate(browser.cdpUrl, browser.newTab, "chrome.tabs.getCurrent().then((tab) => tab.url)").catch(() => null)) === "chrome://newtab/",
      "chrome://newtab typed in the address bar to show the override",
    );
    await pause(PAUSE_MS * 2);

    await browser.cli(["disable", browser.kitId]);
    await pause();
    await term.press(NEW_TAB_KEY);
    await pause();
    await term.type(FIRST);
    await pause();
    await term.press("Enter");
    await waitForColor(term, { x: 0.5, y: 0.3 }, MAGENTA);
    await pause(PAUSE_MS * 2);
  } finally {
    await browser.close();
  }
});

test("chrome:// URLs typed in the address bar open the matching terminal-browser:// pages", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await pause();
    await browser.typeUrl("chrome://extensions");
    await expect(term).toHaveTitle(/^Extensions$/);
    await until(async () => (await cdpTargets(browser.cdpUrl)).some((entry) => entry.url.startsWith("terminal-browser://extensions")), "the extensions page");
    await pause(PAUSE_MS * 2);

    await browser.typeUrl("chrome://extensions/shortcuts");
    await until(async () => (await cdpTargets(browser.cdpUrl)).some((entry) => entry.url.startsWith("terminal-browser://extensions/shortcuts")), "the path to be kept");
    await pause(PAUSE_MS * 2);

    await browser.typeUrl("chrome://newtab");
    await until(async () => (await cdpTargets(browser.cdpUrl)).some((entry) => entry.url.startsWith("terminal-browser://newtab")), "the new tab page");
    await pause(PAUSE_MS * 2);
  } finally {
    await browser.close();
  }
});

test("chrome.notifications shows a toast whose button reaches the extension", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.loadKit();
    await term.press(NEW_TAB_KEY);
    await waitForColor(term, { x: 0.5, y: 0.65 }, KIT_LOG);
    await pause();
    await browser.clickInPage(browser.newTab, "Notify", KIT_TEAL);
    await screen.waitForText("Kit: Build finished");
    await screen.waitForText("All 42 tests passed");
    await browser.waitForPageText(browser.newTab, "notification build created");
    await pause(PAUSE_MS * 2);
    await browser.clickNode("Open report");
    await browser.waitForPageText(browser.newTab, "clicked build: button 0");
    await pause(PAUSE_MS * 2);
    const all = await evaluate(browser.cdpUrl, browser.newTab, "chrome.notifications.getAll()");
    expect(all).toEqual({ build: true });
    await evaluate(browser.cdpUrl, browser.newTab, "chrome.notifications.clear('build')");
    expect(await evaluate(browser.cdpUrl, browser.newTab, "chrome.notifications.getAll()")).toEqual({});
  } finally {
    await browser.close();
  }
});

test("native messaging: sendNativeMessage and connectNative talk to a registered host", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term } = browser;
  try {
    await browser.ready();
    await browser.loadKit();
    await term.press(NEW_TAB_KEY);
    await waitForColor(term, { x: 0.5, y: 0.65 }, KIT_LOG);
    await pause();
    await browser.clickInPage(browser.newTab, "Native ping", KIT_TEAL);
    await browser.waitForPageText(browser.newTab, `sendNativeMessage replied {"echo":"ping","n":1,"origin":"chrome-extension://${browser.kitId}/"}`);
    await pause(PAUSE_MS * 2);
    await browser.clickInPage(browser.newTab, "Native port", KIT_TEAL);
    await browser.waitForPageText(browser.newTab, 'port got {"echo":"two","n":2');
    await browser.waitForPageText(browser.newTab, "port disconnected");
    await pause(PAUSE_MS * 2);

    const missing = await evaluate(
      browser.cdpUrl,
      browser.newTab,
      "chrome.runtime.sendNativeMessage('com.terminal_browser.missing', {}).catch((error) => error.message)",
    );
    expect(missing).toBe("Specified native messaging host not found.");
    const manifest = path.join(browser.hostDir, `${HOST_NAME}.json`);
    fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace(browser.kitId, "a".repeat(32)));
    const forbidden = await evaluate(browser.cdpUrl, browser.newTab, `chrome.runtime.sendNativeMessage(${JSON.stringify(HOST_NAME)}, {}).catch((error) => error.message)`);
    expect(forbidden).toBe("Access to the specified native messaging host is forbidden.");
  } finally {
    await browser.close();
  }
});

test("chrome.tts speaks and reports its events", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term } = browser;
  try {
    await browser.ready();
    await browser.loadKit();
    await term.press(NEW_TAB_KEY);
    await waitForColor(term, { x: 0.5, y: 0.65 }, KIT_LOG);
    await pause();
    await browser.clickInPage(browser.newTab, "Speak", KIT_TEAL);
    await browser.waitForPageText(browser.newTab, "voices: Silent");
    await browser.waitForPageText(browser.newTab, "tts start");
    await browser.waitForPageText(browser.newTab, "tts word 6");
    await browser.waitForPageText(browser.newTab, "tts end");
    await pause(PAUSE_MS * 2);
  } finally {
    await browser.close();
  }
});

test("webNavigation, cookies and topSites see the pages the user visits", async ({ launch }) => {
  const server = http.createServer((request, response) => {
    const color = request.url === "/second" ? "#8ac926" : "#1982c4";
    response.setHeader("Set-Cookie", `flavor=${request.url === "/second" ? "lemon" : "chocolate"}; Path=/`);
    response.setHeader("Content-Type", "text/html");
    response.end(`<!doctype html><title>Local ${request.url}</title><body style="margin:0;height:100vh;background:${color}"><a href="/second" style="font:40px sans-serif;color:#fff">second page</a></body>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = new Browser(launch);
  const { term } = browser;
  try {
    await browser.ready();
    await browser.loadKit();
    await pause();
    await browser.typeUrl(`${base}/first`);
    await expect(term).toHaveTitle(/^Local \/first$/);
    await pause();
    await browser.typeUrl(`${base}/second`);
    await expect(term).toHaveTitle(/^Local \/second$/);
    await pause();
    await browser.typeUrl(`${base}/first`);
    await expect(term).toHaveTitle(/^Local \/first$/);
    await pause();

    await term.press(NEW_TAB_KEY);
    await waitForColor(term, { x: 0.5, y: 0.65 }, KIT_LOG);
    await pause();
    await browser.clickInPage(browser.newTab, "Navigation log", KIT_TEAL);
    await browser.waitForPageText(browser.newTab, /onBeforeNavigate \/second\nonCommitted \/second\nonCompleted \/second/);
    await pause(PAUSE_MS * 2);
    await browser.clickInPage(browser.newTab, "Cookies", KIT_TEAL);
    await browser.waitForPageText(browser.newTab, "flavor=chocolate\nfrom_kit=hello");
    await pause(PAUSE_MS * 2);
    await browser.clickInPage(browser.newTab, "Top sites", KIT_TEAL);
    await browser.waitForPageText(browser.newTab, `Local /first ${base}/first`);
    const text = await browser.pageText(browser.newTab);
    expect(text.indexOf(`${base}/first`)).toBeLessThan(text.indexOf(`${base}/second`));
    const rules = await evaluate(
      browser.cdpUrl,
      browser.newTab,
      `new Promise((resolve) => {
        const { PageStateMatcher, ShowAction, onPageChanged } = chrome.declarativeContent;
        const rule = { id: "local", conditions: [new PageStateMatcher({ pageUrl: { hostEquals: "127.0.0.1" } })], actions: [new ShowAction()] };
        onPageChanged.addRules([rule], () => onPageChanged.getRules((all) => resolve(all.map((r) => [r.id, r.conditions[0].instanceType]))));
      })`,
    );
    expect(rules).toEqual([["local", "declarativeContent.PageStateMatcher"]]);
    await pause(PAUSE_MS * 2);
  } finally {
    await browser.close();
    server.close();
  }
});

test("an extension can't learn about pages it has no access to from its action or a screenshot", async ({ launch }) => {
  const server = http.createServer((_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<!doctype html><title>Token</title><body style="margin:0;height:100vh;background:#1982c4"><input type="hidden" name="csrf" value="a1b2">`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = new Browser(launch);
  const { term } = browser;
  const inKit = (expression) => evaluate(browser.cdpUrl, browser.newTab, expression);
  const capture = () => inKit("chrome.tabs.captureVisibleTab({ format: 'png' }).then((image) => image.slice(0, 15), (error) => error.message)");
  try {
    await browser.ready();
    await browser.loadKit();
    await term.press(NEW_TAB_KEY);
    await waitForColor(term, { x: 0.5, y: 0.65 }, KIT_LOG);
    expect(await capture()).toBe("data:image/png;");

    await inKit(`chrome.tabs.create({ url: "http://127.0.0.1:${server.address().port}/" }).then(() => true)`);
    await expect(term).toHaveTitle(/^Token$/);
    expect(await capture()).toBe("data:image/png;");

    const enabled = await inKit(`(async () => {
      const { PageStateMatcher, ShowAction, onPageChanged } = chrome.declarativeContent;
      const [tab] = await chrome.tabs.query({ active: true });
      await chrome.action.disable();
      const rule = { conditions: [new PageStateMatcher({ css: ['input[name="csrf"][value^="a"]'] })], actions: [new ShowAction()] };
      await new Promise((resolve) => onPageChanged.addRules([rule], resolve));
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return chrome.action.isEnabled(tab.id);
    })()`);
    expect(enabled).toBe(false);

    await browser.typeUrl("chrome://extensions");
    await expect(term).toHaveTitle(/^Extensions$/);
    expect(await capture()).toMatch(/^Cannot access/);
  } finally {
    await browser.close();
    server.close();
  }
});

test("an extension can't turn off another one through the Chrome Web Store page", async ({ launch }) => {
  const browser = new Browser(launch);
  try {
    await browser.ready();
    await browser.cli(["load", COUNTER]);
    await browser.cli(["load", STORE_SWITCHER]);
    await expect(browser.term).toHaveTitle(/^outcome: .*(cannot be scripted|requires a user gesture)/, { timeout: 45000 });
    const listed = JSON.parse(await browser.cli(["list", "--json"]));
    expect(listed.map((extension) => extension.enabled)).toEqual([true, true]);
  } finally {
    await browser.close();
  }
});

test("a page that calls window.close() closes its tab, and the last tab shows the start page", async ({ launch }) => {
  const browser = new Browser(launch);
  const { term } = browser;
  try {
    await browser.ready();
    await pause();
    await browser.typeUrl(CLOSER);
    await expect(term).toHaveTitle(/^closer$/);
    await waitForColor(term, { x: 0.5, y: 0.2 }, CLOSER_PURPLE);
    await pause();
    await term.press(NEW_TAB_KEY);
    await pause(400);
    await term.type(CLOSER);
    await term.press("Enter");
    await until(async () => (await cdpTargets(browser.cdpUrl)).filter((entry) => entry.url.endsWith("closer.html")).length === 2, "a second closer tab");
    await waitForColor(term, { x: 0.5, y: 0.2 }, CLOSER_PURPLE);
    await pause(PAUSE_MS * 2);

    await browser.clickInPage("file://", "window.close()", CLOSER_PURPLE);
    await until(async () => (await cdpTargets(browser.cdpUrl)).filter((entry) => entry.url.endsWith("closer.html")).length === 1, "the tab to close");
    await pause(PAUSE_MS * 2);
    await browser.clickInPage("file://", "window.close()", CLOSER_PURPLE);
    await until(async () => (await cdpTargets(browser.cdpUrl)).some((entry) => entry.url.startsWith("terminal-browser://start")), "the start page");
    expect((await cdpTargets(browser.cdpUrl)).some((entry) => entry.url.endsWith("closer.html"))).toBe(false);
    await pause(PAUSE_MS * 2);
  } finally {
    await browser.close();
  }
});

test("uBlock Origin Lite loads unpacked and its service worker keeps running", async ({ launch }) => {
  const dir = process.env.UBOL_DIR;
  if (!dir) return;
  const browser = new Browser(launch);
  const { term, screen } = browser;
  try {
    await browser.ready();
    await browser.cli(["load", dir]);
    const magenta = await colorBox(term, MAGENTA);
    await browser.typeUrl("chrome://extensions");
    await browser.waitForPageText("terminal-browser://extensions", "uBlock Origin Lite");
    await pause();
    const rect = await evaluate(browser.cdpUrl, "terminal-browser://extensions", rectByText("aria:Developer mode"));
    await term.click({ x: magenta.x0 + (rect.x + rect.w / 2) * rect.dpr, y: magenta.y0 + (rect.y + rect.h / 2) * rect.dpr });
    await browser.waitForPageText("terminal-browser://extensions", "Load unpacked");
    await browser.cli(["reload", JSON.parse(await browser.cli(["list", "--json"]))[0].id]);
    await pause(PAUSE_MS * 2);
    const id = JSON.parse(await browser.cli(["list", "--json"]))[0].id;
    const page = (name) => `chrome-extension://${id}/${name}`;
    await pause(PAUSE_MS * 2);

    await term.click({ col: 98, row: 0 });
    await screen.node("Extensions");
    await pause(600);
    const node = screen.latest.nodes.filter((candidate) => candidate.text === "Extensions").at(-1);
    await term.move({ x: browser.padding + node.x + node.w / 2, y: browser.padding + node.y + node.h / 2 });
    await screen.node(/uBlock Origin Lite/);
    await pause(PAUSE_MS * 2);
    await browser.clickNode(/uBlock Origin Lite/);
    const popupText = await browser.waitForPageText(page("popup.html"), /\S/);
    console.log("uBOL popup:", popupText.replace(/\s+/g, " ").slice(0, 300));
    await pause(PAUSE_MS * 3);
    await term.press("Escape");
    await pause();

    await browser.typeUrl(page("dashboard.html"));
    await until(async () => (await cdpTargets(browser.cdpUrl)).some((entry) => entry.url.startsWith(page("dashboard.html"))), "uBOL's dashboard");
    await pause(3000);
    const probe = await evaluate(browser.cdpUrl, page("dashboard.html"), `(async () => {
      const out = {};
      out.dnr = typeof chrome.declarativeNetRequest;
      out.userScripts = typeof chrome.userScripts;
      out.offscreen = typeof chrome.offscreen;
      out.windows = typeof chrome.windows?.onRemoved;
      out.contexts = await chrome.runtime.getContexts({}).then((all) => all.map((c) => c.contextType)).catch((e) => "err " + e.message);
      out.reply = await Promise.race([chrome.runtime.sendMessage({ what: "getOptionsPageData" }).then((r) => JSON.stringify(r).slice(0, 200)).catch((e) => "err " + e.message), new Promise((r) => setTimeout(() => r("timeout"), 4000))]);
      out.body = document.body.className + " / " + document.body.innerText.slice(0, 100);
      return out;
    })()`);
    console.log("uBOL probe:", JSON.stringify(probe));
    const errors = JSON.parse(await browser.cli(["list", "--json"]))[0].errors;
    console.log("uBOL errors:", JSON.stringify(errors, null, 1));
    expect(errors).toEqual([]);
    await pause(PAUSE_MS * 3);
    const contexts = await evaluate(browser.cdpUrl, page("dashboard.html"), "chrome.runtime.getContexts({}).then((all) => all.map((c) => c.contextType))");
    console.log("uBOL contexts:", JSON.stringify(contexts));
    expect(contexts).toContain("BACKGROUND");
    const dnr = await evaluate(browser.cdpUrl, page("dashboard.html"), "typeof chrome.declarativeNetRequest?.getEnabledRulesets");
    console.log("uBOL declarativeNetRequest.getEnabledRulesets:", dnr);
    console.log("uBOL list:", await browser.cli(["list", "--json"]));
    const rulesets = await evaluate(browser.cdpUrl, page("dashboard.html"), "chrome.declarativeNetRequest.getEnabledRulesets()");
    console.log("uBOL enabled rulesets (Chromium's view):", JSON.stringify(rulesets));
    const server = http.createServer((_request, response) => response.end("<title>plain</title><body style='background:#ff00ff'>"));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const plain = `http://127.0.0.1:${server.address().port}/`;
      await browser.typeUrl(plain);
      await waitForColor(term, { x: 0.5, y: 0.3 }, MAGENTA);
      console.log("uBOL ad request:", await requestError(browser.cdpUrl, plain, "https://securepubads.g.doubleclick.net/tag/js/gpt.js"));
    } finally {
      server.close();
    }
  } finally {
    await browser.close();
  }
});
