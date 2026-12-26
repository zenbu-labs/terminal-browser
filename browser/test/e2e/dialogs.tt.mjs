import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColor, waitForColorGone } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { MAC, page, sandbox, until } from "./harness.mjs";

const PAGE = { col: 50, row: 18 };
const LINK = { col: 50, row: 27 };
const PAGE_COLOR_AT = { x: 0.5, y: 0.6 };
const NEW_TAB_CARD = { x: 0.5, y: 0.14 };
const CLOSE_TAB_KEY = MAC ? "cmd+w" : "ctrl+w";

async function serve() {
  const requests = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      requests.push({ method: request.method, url: request.url, body });
      const html = (markup) => response.writeHead(200, { "content-type": "text/html" }).end(markup);
      if (request.url === "/other") html("<title>other</title>");
      else if (request.url === "/docs") html("<title>docs</title>");
      else if (request.url === "/inbox") html("<title>inbox</title>");
      else if (request.url === "/save") html("<title>saved</title>");
      else html(fs.readFileSync(page("dialog.html")));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, requests, close: () => server.close() };
}

function requestsFor(site, url) {
  return JSON.stringify(site.requests.filter((request) => request.url === url));
}

async function withBrowser(launch, startPath, run) {
  const site = await serve();
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const screen = new Screen(screenSocket);
  try {
    const term = box.open(launch, [`${site.url}${startPath}`], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
    await expect(term).toHaveTitle(/^dialog$/, { timeout: 60000 });
    await waitForColor(term, PAGE_COLOR_AT, "#ff00ff");
    const { padding } = await term.info();
    const clickNode = async (text) => {
      const node = await screen.node(text);
      await term.click({ x: padding + node.x + node.w / 2, y: padding + node.y + node.h / 2 });
    };
    const open = async (target) => {
      await term.press("ctrl+l");
      // fixme: placeholder copy
      await screen.until((drawn) => drawn.nodes.some((node) => node.text.startsWith("http://")), "the address card");
      await term.type(`${site.url}${target}`);
      await term.press("Enter");
    };
    const openTab = async (target) => {
      await term.press("ctrl+t");
      await waitForColorGone(term, NEW_TAB_CARD, "#ff00ff");
      await term.type(`${site.url}${target}`);
      await term.press("Enter");
    };
    const tabTitles = async () => (await box.browsers())[0].tabs.map((tab) => tab.title).join(",");
    await run({ term, screen, site, box, padding, clickNode, open, openTab, tabTitles });
  } finally {
    screen.close();
    site.close();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    await box.cleanup();
  }
}

async function ask(term, screen, site, text) {
  await screen.waitForGone(text);
  await term.click(PAGE);
  await expect(term).toHaveTitle(/^asking$/);
  await screen.waitForText(`${site.host} says`);
  await screen.waitForText(text);
}

test("alert, confirm and prompt ask the person and hand their answer back to the page", async ({ launch }) => {
  await withBrowser(launch, "/dialog?alert", async ({ term, screen, site, clickNode, open }) => {
    await ask(term, screen, site, "Your draft was saved");
    await screen.node("OK");
    await screen.nodeGone("Cancel");
    await term.press("Enter");
    await expect(term).toHaveTitle(/^alerted:undefined$/);
    await screen.waitForGone("Your draft was saved");

    await open("/dialog?confirm");
    await expect(term).toHaveTitle(/^dialog$/);
    await ask(term, screen, site, "Delete everything?");
    await term.press("Enter");
    await expect(term).toHaveTitle(/^confirmed:true$/);
    await screen.waitForGone("Delete everything?");
    await ask(term, screen, site, "Delete everything?");
    await term.press("Escape");
    await expect(term).toHaveTitle(/^confirmed:false$/);
    await ask(term, screen, site, "Delete everything?");
    await clickNode("Cancel");
    await expect(term).toHaveTitle(/^confirmed:false$/);
    await ask(term, screen, site, "Delete everything?");
    await clickNode("OK");
    await expect(term).toHaveTitle(/^confirmed:true$/);

    await open("/dialog?prompt");
    await expect(term).toHaveTitle(/^dialog$/);
    await ask(term, screen, site, "What is your name?");
    await screen.node("anon");
    await term.type("rob");
    await term.press("Enter");
    await expect(term).toHaveTitle(/^prompted:"rob"$/);
    await screen.waitForGone("What is your name?");
    await ask(term, screen, site, "What is your name?");
    await term.press("Escape");
    await expect(term).toHaveTitle(/^prompted:null$/);

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  });
}, { timeout: 90000 });

test("a prompt shows what was typed into it after its tab is left and returned to, and submits that", async ({ launch }) => {
  await withBrowser(launch, "/dialog?prompt", async ({ term, screen, site, clickNode, openTab }) => {
    await openTab("/other");
    await expect(term).toHaveTitle(/^other$/);
    await term.press("ctrl+shift+tab");
    await expect(term).toHaveTitle(/^dialog$/);
    await waitForColor(term, PAGE_COLOR_AT, "#ff00ff");
    await ask(term, screen, site, "What is your name?");
    await screen.node("anon");
    await term.type("rob");
    await screen.node("rob");

    await term.press("ctrl+tab");
    await expect(term).toHaveTitle(/^other$/);
    await screen.waitForGone("What is your name?");
    await term.press("ctrl+shift+tab");
    await expect(term).toHaveTitle(/^asking$/);
    await screen.waitForText("What is your name?");
    await screen.node("rob");
    await screen.nodeGone("anon");
    await clickNode("OK");
    await expect(term).toHaveTitle(/^prompted:"rob"$/);
  });
}, { timeout: 90000 });

test("a page that guards against leaving asks before it is navigated away or closed", async ({ launch }) => {
  await withBrowser(launch, "/dialog?leave", async ({ term, screen, open }) => {
    await term.click(PAGE);
    await expect(term).toHaveTitle(/^guarded$/);

    await open("/other");
    await screen.waitForText("Leave site?");
    await term.press("Escape");
    await screen.waitForGone("Leave site?");
    await expect(term).toHaveTitle(/^guarded$/);

    await term.press("ctrl+r");
    await screen.waitForText("Reload site?");
    await term.press("Escape");
    await screen.waitForGone("Reload site?");

    await term.press(CLOSE_TAB_KEY);
    await screen.waitForText("Leave site?");
    await term.press("Escape");
    await screen.waitForGone("Leave site?");
    await expect(term).toHaveTitle(/^guarded$/);

    await open("/other");
    await screen.waitForText("Leave site?");
    await term.press("Enter");
    await expect(term).toHaveTitle(/^other$/);
    await screen.waitForGone("Leave site?");

    await term.press("ctrl+[");
    await expect(term).toHaveTitle(/^dialog$/);
    await waitForColor(term, PAGE_COLOR_AT, "#ff00ff");
    await term.click(PAGE);
    await expect(term).toHaveTitle(/^guarded$/);
    await term.press(CLOSE_TAB_KEY);
    await screen.waitForText("Leave site?");
    await term.press("Enter");
    await expect(term).toHaveExited({ code: 0 });
  });
}, { timeout: 90000 });

test("a page-initiated navigation from a guarded page leaves without a prompt, and nothing is replayed", async ({ launch }) => {
  await withBrowser(launch, "/dialog?leave", async ({ term, screen, site }) => {
    await term.click(PAGE);
    await expect(term).toHaveTitle(/^guarded$/);
    await term.click(LINK);
    await expect(term).toHaveTitle(/^other$/);
    expect(screen.latest.text).not.toContain("Leave site?");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(requestsFor(site, "/other")).toBe(JSON.stringify([{ method: "GET", url: "/other", body: "" }]));
  });
}, { timeout: 90000 });

test("a form a guarded page submits reaches the server with its method and body", async ({ launch }) => {
  await withBrowser(launch, "/dialog?post", async ({ term, screen, site }) => {
    await term.click(PAGE);
    await expect(term).toHaveTitle(/^guarded$/);
    await term.click(PAGE);
    await expect(term).toHaveTitle(/^saved$/);
    expect(screen.latest.text).not.toContain("Leave site?");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(requestsFor(site, "/save")).toBe(
      JSON.stringify([{ method: "POST", url: "/save", body: "draft=edited+text" }]),
    );
  });
}, { timeout: 90000 });

test("a dialog from a background tab waits for that tab without taking focus", async ({ launch }) => {
  await withBrowser(launch, "/dialog?later", async ({ term, screen, box, site }) => {
    await term.click(PAGE);
    await expect(term).toHaveTitle(/^waiting$/);
    await term.press("ctrl+t");
    await waitForColorGone(term, NEW_TAB_CARD, "#ff00ff");
    await term.type(`${site.url}/dialog?type`);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^dialog$/);

    const titles = async () => (await box.browsers())[0].tabs.map((tab) => tab.title).join(",");
    // fixme: placeholder copy
    await until(async () => (await titles()) === "asking,dialog", "the background tab to be asking");
    expect(screen.latest.text).not.toContain("Asked from the background");
    await term.type("abc");
    await expect(term).toHaveTitle(/^typed:abc$/);
    expect(screen.latest.text).not.toContain("Asked from the background");

    await term.press("ctrl+shift+tab");
    await expect(term).toHaveTitle(/^asking$/);
    await screen.waitForText("Asked from the background");
    await term.press("Enter");
    await expect(term).toHaveTitle(/^confirmed:true$/);
  });
}, { timeout: 90000 });

test("closing a background tab that guards against leaving brings it forward to ask, and leaving returns to the tab being viewed", async ({ launch }) => {
  await withBrowser(launch, "/dialog?leave", async ({ term, screen, site, padding, openTab, tabTitles }) => {
    await term.click(PAGE);
    await expect(term).toHaveTitle(/^guarded$/);
    await openTab("/docs");
    await expect(term).toHaveTitle(/^docs$/);
    await openTab("/inbox");
    await expect(term).toHaveTitle(/^inbox$/);

    const closeGuardedTab = async () => {
      const title = await screen.settledNode(`${new URL(site.url).host}/dialog?leave`);
      const y = Math.round(padding + title.y + title.h / 2);
      const x = Math.round(padding + title.x - title.h * 0.775);
      const reach = Math.round(title.h / 2);
      const closeButtonDrawn = async () => {
        const slot = await term.pixels({ region: { x: x - reach, y: y - reach, w: reach * 2, h: reach * 2 } });
        return slot.at(x, y).slice(0, 3).join() !== slot.at(x - reach, y - reach).slice(0, 3).join();
      };
      await term.move({ x: padding + title.x + title.w / 2, y });
      // fixme: placeholder copy
      await until(closeButtonDrawn, "the close button on the hovered tab", 15000);
      await term.click({ x, y });
    };

    await closeGuardedTab();
    await screen.waitForText("Leave site?");
    await expect(term).toHaveTitle(/^guarded$/);
    await term.press("Escape");
    await screen.waitForGone("Leave site?");
    await expect(term).toHaveTitle(/^guarded$/);
    expect(await tabTitles()).toBe("guarded,docs,inbox");

    await term.press("ctrl+shift+tab");
    await expect(term).toHaveTitle(/^inbox$/);
    await closeGuardedTab();
    await screen.waitForText("Leave site?");
    await expect(term).toHaveTitle(/^guarded$/);
    await term.press("Enter");
    await expect(term).toHaveTitle(/^inbox$/);
    // fixme: placeholder copy
    await until(async () => (await tabTitles()) === "docs,inbox", "the docs and inbox tabs to be left");
  });
}, { timeout: 90000 });
