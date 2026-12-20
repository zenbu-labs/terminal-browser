import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng, waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { alive, sandbox, until } from "./harness.mjs";

const FIRST = path.resolve(import.meta.dirname, "pages/first.html");
const SCRIPTER = path.resolve(import.meta.dirname, "extensions/scripter");
const MAGENTA = "#ff00ff";
const NAVY = "#1d3557";
const PAINTED = "#2d6a4f";
const BLOCKED_BG = "#2a9d8f";
const LOADED_BG = "#9b2226";
// Blocked by uBOL's Peter Lowe list. Scripts like gpt.js get redirect rules, which need host access uBOL lacks by default.
const AD_IMAGE = "https://ad.doubleclick.net/favicon.ico";
const AD_LISTS = ["ublock-filters", "easylist", "easyprivacy", "pgl"];
const AD_LIST_NAMES = ["EasyList", "EasyPrivacy", "Peter Lowe – Ads, trackers, and more", "uBlock filters – Ads, trackers, and more"];
const PAUSE_MS = Number(process.env.EXTENSIONS_PAUSE_MS ?? 1000);
const APP = process.env.PIXEL_ELECTRON_APP ?? path.resolve(import.meta.dirname, "../../../pixel/packages/pixel/electron/dist/Electron.app");

const pause = (ms = PAUSE_MS) => new Promise((resolve) => setTimeout(resolve, ms));

function electronExecutable(app) {
  if (!app.endsWith(".app")) return app;
  const info = spawnSync("plutil", ["-extract", "CFBundleExecutable", "raw", path.join(app, "Contents", "Info.plist")], { encoding: "utf8" });
  return path.join(app, "Contents", "MacOS", info.stdout.trim());
}

// Only pixel's Electron patches add session.extensions.setUserScriptsAllowed, together with static DNR rulesets.
function hasExtensionPatches() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-patch-check-"));
  try {
    const main = path.join(dir, "main.js");
    fs.writeFileSync(
      main,
      `const { app, session } = require("electron");
       app.whenReady().then(() => { console.log("setUserScriptsAllowed:" + typeof session.defaultSession.extensions.setUserScriptsAllowed); app.exit(0); });`,
    );
    const result = spawnSync(electronExecutable(APP), [main, `--user-data-dir=${path.join(dir, "data")}`], {
      encoding: "utf8",
      timeout: 60000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "" },
    });
    return (result.stdout ?? "").includes("setUserScriptsAllowed:function");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const PATCHED = hasExtensionPatches();
if (!PATCHED) console.log(`extensions-patches: ${APP} has no extension patches, skipping`);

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
  return box;
}

async function cdpTargets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return response.json();
}

async function withTarget(port, urlPrefix, use) {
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
    return await use(socket);
  } finally {
    socket.close();
  }
}

function evaluate(port, urlPrefix, expression) {
  return withTarget(port, urlPrefix, async (socket) => {
    const reply = await new Promise((resolve) => {
      socket.onmessage = (event) => resolve(JSON.parse(event.data));
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
    });
    return reply.result?.result?.value;
  });
}

// How an image request from the page at `urlPrefix` ended: "ok" or Chromium's net error.
function requestOutcome(port, urlPrefix, url) {
  return withTarget(port, urlPrefix, (socket) => {
    const ids = new Set();
    return new Promise((resolve) => {
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.method === "Network.requestWillBeSent" && message.params.request.url.startsWith(url)) ids.add(message.params.requestId);
        if (!ids.has(message.params?.requestId)) return;
        if (message.method === "Network.loadingFailed") resolve(message.params.errorText);
        if (message.method === "Network.loadingFinished") resolve("ok");
      };
      socket.send(JSON.stringify({ id: 1, method: "Network.enable" }));
      socket.send(JSON.stringify({ id: 2, method: "Runtime.evaluate", params: { expression: `new Image().src = ${JSON.stringify(url)}` } }));
      setTimeout(() => resolve("timeout"), 15000);
    });
  });
}

function rectByAria(label) {
  return `(() => {
    const element = document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)});
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { x: box.x, y: box.y, w: box.width, h: box.height, dpr: devicePixelRatio, checked: element.getAttribute("aria-checked") };
  })()`;
}

function rectByText(text) {
  return `(() => {
    const all = [...document.querySelectorAll("body *")].filter((element) => {
      const box = element.getBoundingClientRect();
      return element.textContent.trim() === ${JSON.stringify(text)} && box.width > 0 && box.height > 0;
    });
    const smallest = all.sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)[0];
    if (!smallest) return null;
    const box = smallest.getBoundingClientRect();
    return { x: box.x, y: box.y, w: box.width, h: box.height, dpr: devicePixelRatio };
  })()`;
}

function serve(routes) {
  const server = http.createServer((request, response) => {
    const body = routes[new URL(request.url, "http://x").pathname];
    if (body === undefined) {
      response.statusCode = 404;
      response.end();
      return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(body);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const TARGET_PAGE = `<!doctype html><title>target</title>
<body style="margin:0;height:100vh;background:${NAVY};color:white;font:32px system-ui;padding:24px;box-sizing:border-box">no user script</body>`;

const ADS_PAGE = `<!doctype html><title>ads</title>
<body style="margin:0;height:100vh;background:#555;color:white;font:32px system-ui;padding:24px;box-sizing:border-box">
<p>${AD_IMAGE}</p>
<p id="status">loading…</p>
<script>
  const show = (text, color) => { document.getElementById("status").textContent = text; document.body.style.background = color; };
  const image = new Image();
  image.onload = () => show("ad loaded: NOT blocked", ${JSON.stringify(LOADED_BG)});
  image.onerror = () => show("ad blocked", ${JSON.stringify(BLOCKED_BG)});
  image.src = ${JSON.stringify(AD_IMAGE)} + "?" + Date.now();
</script>`;

class Browser {
  constructor(launch) {
    this.launch = launch;
    this.home = fs.mkdtempSync("/tmp/tb-home-");
    this.box = sandbox({}, { home: this.home });
    this.term = this.box.open(launch, [FIRST]);
  }

  async ready() {
    await expect(this.term).toHaveTitle(/^first$/, { timeout: 60000 });
    await waitForColor(this.term, { x: 0.5, y: 0.25 }, MAGENTA);
    this.page = await until(() => colorBox(this.term, MAGENTA), "the first page");
    const [browser] = await this.box.browsers();
    this.cdpPort = browser.cdpPort;
    this.pid = browser.pid;
  }

  // Quits the browser and its daemon, then opens it again on the same profile.
  async restart() {
    await this.term.close();
    await this.box.untilWithLog(async () => (await this.box.browsers()).length === 0, "the browser to close with its terminal");
    await this.box.cli(["shutdown"]);
    await this.box.untilWithLog(() => !alive(this.pid), "the daemon to exit");
    this.term = this.box.open(this.launch, [FIRST]);
    await this.ready();
  }

  cli(args) {
    return this.box.cli(["extensions", ...args]);
  }

  async load(dir) {
    await this.cli(["load", dir]);
    const resolved = fs.realpathSync(dir);
    const listed = JSON.parse(await this.cli(["list", "--json"]));
    return listed.find((extension) => extension.path === resolved).id;
  }

  async typeUrl(url) {
    await this.term.press("ctrl+l");
    await pause(400);
    await this.term.type(url);
    await pause(300);
    await this.term.press("Enter");
  }

  pageText(urlPrefix) {
    return evaluate(this.cdpPort, urlPrefix, "document.body.innerText").then((text) => text ?? "");
  }

  waitForPageText(urlPrefix, wanted, timeout = 20000) {
    return until(async () => {
      const text = await this.pageText(urlPrefix).catch(() => "");
      return (typeof wanted === "string" ? text.includes(wanted) : wanted.test(text)) && text;
    }, `${JSON.stringify(String(wanted))} on ${urlPrefix}`, timeout);
  }

  async clickText(urlPrefix, text) {
    const rect = await until(() => evaluate(this.cdpPort, urlPrefix, rectByText(text)), `${JSON.stringify(text)} on ${urlPrefix}`);
    await this.term.click({ x: this.page.x0 + (rect.x + rect.w / 2) * rect.dpr, y: this.page.y0 + (rect.y + rect.h / 2) * rect.dpr });
  }

  async clickSwitch(urlPrefix, label) {
    const rect = await until(() => evaluate(this.cdpPort, urlPrefix, rectByAria(label)), `the ${label} switch`);
    await this.term.click({ x: this.page.x0 + (rect.x + rect.w / 2) * rect.dpr, y: this.page.y0 + (rect.y + rect.h / 2) * rect.dpr });
    const wanted = rect.checked === "true" ? "false" : "true";
    await until(async () => (await evaluate(this.cdpPort, urlPrefix, rectByAria(label)))?.checked === wanted, `${label} to turn ${wanted === "true" ? "on" : "off"}`);
  }

  async close() {
    await this.box.cleanup();
    fs.rmSync(this.home, { recursive: true, force: true });
  }
}

async function setUserScripts(browser, id, on) {
  const details = `terminal-browser://extensions/?id=${id}`;
  await browser.typeUrl(details);
  await browser.waitForPageText(details, "Allow User Scripts");
  await pause();
  const current = (await evaluate(browser.cdpPort, details, rectByAria("Allow User Scripts"))).checked === "true";
  if (current !== on) await browser.clickSwitch(details, "Allow User Scripts");
  await pause(PAUSE_MS * 2);
}

async function expectStatus(browser, id, api) {
  const status = `chrome-extension://${id}/status.html`;
  await browser.typeUrl(status);
  await browser.waitForPageText(status, `chrome.userScripts: ${api}`);
  if (api === "object") await browser.waitForPageText(status, "registered: paint");
  await pause(PAUSE_MS * 2);
}

async function expectTarget(browser, url, painted) {
  await browser.typeUrl(url);
  await waitForColor(browser.term, { x: 0.5, y: 0.5 }, painted ? PAINTED : NAVY);
  await browser.waitForPageText(url, painted ? "user script ran" : "no user script");
  expect(await evaluate(browser.cdpPort, url, "document.documentElement.dataset.userScript ?? null")).toBe(painted ? "ran" : null);
  await pause(PAUSE_MS * 2);
}

test("chrome.userScripts only exists once Allow User Scripts is on, and its scripts run on pages", async ({ launch }) => {
  if (!PATCHED) return;
  const server = await serve({ "/target": TARGET_PAGE });
  const target = `http://127.0.0.1:${server.address().port}/target`;
  const browser = new Browser(launch);
  try {
    await browser.ready();
    const id = await browser.load(SCRIPTER);
    await pause();

    await expectStatus(browser, id, "undefined");
    await expectTarget(browser, target, false);

    await setUserScripts(browser, id, true);
    await expectStatus(browser, id, "object");
    await expectTarget(browser, target, true);

    await browser.restart();
    await expectTarget(browser, target, true);

    await setUserScripts(browser, id, false);
    await expectTarget(browser, target, false);
    await expectStatus(browser, id, "undefined");
  } finally {
    await browser.close();
    server.close();
  }
});

// A real-world extension, downloaded separately: UBOL_DIR=<unzipped uBOLite chromium build>.
test("uBlock Origin Lite's built-in lists block ads, and turning them off from its dashboard lasts across a restart", async ({ launch }) => {
  const dir = process.env.UBOL_DIR;
  if (!PATCHED || !dir) return;
  const server = await serve({ "/ads": ADS_PAGE });
  const ads = `http://127.0.0.1:${server.address().port}/ads`;
  const browser = new Browser(launch);
  try {
    await browser.ready();
    const id = await browser.load(dir);
    const dashboard = `chrome-extension://${id}/dashboard.html`;
    await pause(PAUSE_MS * 2);

    await browser.typeUrl(ads);
    await waitForColor(browser.term, { x: 0.5, y: 0.5 }, BLOCKED_BG);
    await browser.waitForPageText(ads, "ad blocked");
    expect(await requestOutcome(browser.cdpPort, ads, AD_IMAGE)).toBe("net::ERR_BLOCKED_BY_CLIENT");
    await pause(PAUSE_MS * 2);

    await browser.typeUrl(dashboard);
    await browser.waitForPageText(dashboard, /\S/);
    const defaults = await until(
      async () => {
        const enabled = await evaluate(browser.cdpPort, dashboard, "chrome.declarativeNetRequest.getEnabledRulesets()");
        return enabled?.length && enabled;
      },
      "uBOL's enabled rulesets",
    );
    console.log("uBOL enabled rulesets:", JSON.stringify(defaults));
    expect(AD_LISTS.filter((ruleset) => !defaults.includes(ruleset))).toEqual([]);
    await evaluate(browser.cdpPort, dashboard, "document.querySelector('[data-pane=\"rulesets\"]')?.click()");
    await pause(PAUSE_MS * 2);
    const kept = defaults.filter((ruleset) => !AD_LISTS.includes(ruleset));
    for (const name of AD_LIST_NAMES) {
      await browser.clickText(dashboard, name);
      await pause(PAUSE_MS / 2);
    }
    await until(
      async () => JSON.stringify((await evaluate(browser.cdpPort, dashboard, "chrome.declarativeNetRequest.getEnabledRulesets()"))?.sort()) === JSON.stringify([...kept].sort()),
      "the ad lists to turn off",
    );
    await pause(PAUSE_MS * 2);

    await browser.typeUrl(ads);
    await browser.waitForPageText(ads, "ad loaded");
    expect(await requestOutcome(browser.cdpPort, ads, AD_IMAGE)).toBe("ok");
    await pause(PAUSE_MS * 2);

    await browser.restart();
    await browser.typeUrl(ads);
    await browser.waitForPageText(ads, "ad loaded");
    expect(await requestOutcome(browser.cdpPort, ads, AD_IMAGE)).toBe("ok");
    await browser.typeUrl(dashboard);
    const afterRestart = await until(() => evaluate(browser.cdpPort, dashboard, "chrome.declarativeNetRequest.getEnabledRulesets()"), "uBOL's rulesets after the restart");
    expect([...afterRestart].sort()).toEqual([...kept].sort());
    await pause(PAUSE_MS * 2);

    await evaluate(browser.cdpPort, dashboard, `chrome.runtime.sendMessage({ what: "applyRulesets", enabledRulesets: ${JSON.stringify(defaults)} })`);
    await until(async () => (await evaluate(browser.cdpPort, dashboard, "chrome.declarativeNetRequest.getEnabledRulesets()"))?.length === defaults.length, "the ad lists to turn back on");
    await browser.typeUrl(ads);
    await waitForColor(browser.term, { x: 0.5, y: 0.5 }, BLOCKED_BG);
    expect(await requestOutcome(browser.cdpPort, ads, AD_IMAGE)).toBe("net::ERR_BLOCKED_BY_CLIENT");
    await pause(PAUSE_MS * 2);
  } finally {
    await browser.close();
    server.close();
  }
});

const PAINT_SCRIPT = `// ==UserScript==
// @name        Paint target
// @match       http://127.0.0.1/*
// @grant       none
// ==/UserScript==
document.body.style.background = "${PAINTED}";
document.body.textContent = "user script ran";
document.documentElement.dataset.userScript = "ran";
`;

// The Violentmonkey MV3 beta, downloaded separately: VM_DIR=<unzipped Violentmonkey-beta-mv3 zip>.
test("Violentmonkey runs its user scripts once Allow User Scripts is on", async ({ launch }) => {
  const dir = process.env.VM_DIR;
  if (!PATCHED || !dir) return;
  const server = await serve({ "/target": TARGET_PAGE });
  const target = `http://127.0.0.1:${server.address().port}/target`;
  const browser = new Browser(launch);
  try {
    await browser.ready();
    const id = await browser.load(dir);
    const options = `chrome-extension://${id}/options/index.html`;
    await browser.typeUrl(options);
    await browser.waitForPageText(options, /\S/);
    expect(await evaluate(browser.cdpPort, options, "typeof chrome.userScripts")).toBe("undefined");
    await pause(PAUSE_MS * 2);

    await setUserScripts(browser, id, true);
    await browser.typeUrl(options);
    await browser.waitForPageText(options, /\S/);
    expect(await evaluate(browser.cdpPort, options, "typeof chrome.userScripts")).toBe("object");
    const saved = await evaluate(
      browser.cdpPort,
      options,
      `chrome.runtime.sendMessage({ cmd: "ParseScript", data: { code: ${JSON.stringify(PAINT_SCRIPT)} } }).then((reply) => JSON.stringify(reply).slice(0, 200), (error) => "error " + error.message)`,
    );
    console.log("Violentmonkey ParseScript:", saved);
    await browser.typeUrl(options);
    await browser.waitForPageText(options, "Paint target");
    await pause(PAUSE_MS * 2);
    await expectTarget(browser, target, true);

    await setUserScripts(browser, id, false);
    await expectTarget(browser, target, false);
  } finally {
    await browser.close();
    server.close();
  }
});
