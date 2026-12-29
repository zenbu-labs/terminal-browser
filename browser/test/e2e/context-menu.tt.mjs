import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng, waitForColor } from "../../../pixel/packages/pixel/test/e2e/png.mjs";
import { Screen, screenSocketPath } from "../../../pixel/packages/pixel/test/e2e/screen.mjs";
import { page, sandbox, until, withClipboard } from "./harness.mjs";

const ORANGE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAKUlEQVR42u3NsQ0AAAgDoJ7v1/YMHUjYyU5ORCwWi8VisVgsFovFf+MCDgQpOhnRF0MAAAAASUVORK5CYII=", "base64");
const IMAGE = { col: 25, row: 6 };
const LINKED_IMAGE = { col: 75, row: 6 };
const CANVAS = { col: 25, row: 12 };
const FRAME_IMAGE = { col: 56, row: 12 };
const FRAME_PROTECTED_SVG = { col: 69, row: 12 };
const FRAME_PRIVATE_SVG = { col: 81, row: 12 };
const FRAME_CANVAS = { col: 94, row: 12 };
const FRAME_PROTECTED_SVG_AT = { x: 0.69, y: 0.4 };
const WORD = { col: 3, row: 16 };
const INPUT = { col: 75, row: 19 };
const BLANK = { col: 25, row: 26 };
const LINK = { col: 53, row: 23 };
const GRAB_PAGE = page("grab.html");
const GRAB_BUTTON = { col: 50, row: 25 };
const GRAB_SCROLLED_PAGE = page("grab-scrolled.html");
const GRAB_SCROLLED_BUTTON = { x: 300, y: 250 };

async function serve(imageName) {
  const server = http.createServer((request, response) => {
    const html = (body) => response.writeHead(200, { "content-type": "text/html" }).end(body);
    if (request.url === "/orange.png") {
      response.writeHead(200, { "content-type": "image/png", "content-disposition": `inline; filename="${imageName}"` }).end(ORANGE);
    } else if (request.url === "/frame.html") {
const main = `http://127.0.0.1:${server.address().port}`;
      html(`<style>body { margin: 0; display: flex } body > * { width: 25vw; height: 100vh }</style>
        <img src="/orange.png"><img src="${main}/protected.svg"><img src="${main}/private.svg" referrerpolicy="no-referrer"><canvas></canvas>`);
    } else if (request.url === "/protected.svg" || request.url === "/private.svg") {
      const named = request.headers.referer?.startsWith("http://localhost:") ?? false;
      if (named !== (request.url === "/protected.svg")) return response.writeHead(403).end();
      response
        .writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" })
        .end('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="24"><rect width="60" height="24" fill="#00aa44"/></svg>');
    } else if (request.url === "/linked.html") {
      html("<title>linked</title>");
    } else {
      html(fs.readFileSync(page("context-menu.html")));
    }
  });
  await new Promise((resolve) => server.listen(0, resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function browse(launch, run) {
  const imageName = `terminal-browser-e2e-${process.pid}-${Date.now()}.png`;
  const site = await serve(imageName);
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const screen = new Screen(screenSocket);
  try {
    const term = box.open(launch, [`${site.url}/`], { env: { PIXEL_SCREEN_SOCKET: screenSocket } });
    await expect(term).toHaveTitle(/^context menu$/, { timeout: 60000 });
    await waitForColor(term, FRAME_PROTECTED_SVG_AT, "#00aa44");
    const { padding } = await term.info();
    const openMenu = async (place, item) => {
      await term.click(place, { button: "right" });
      return screen.settledNode(item);
    };
    const choose = async (place, item) => {
      const node = await openMenu(place, item);
      await term.click({ x: padding + node.x + node.w / 2, y: padding + node.y + node.h / 2 });
      await screen.waitForGone(item);
    };
    await run({ term, box, site, screen, imageName, openMenu, choose });
  } finally {
    screen.close();
    site.close();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    await box.cleanup();
  }
}

for (const [what, place, pasted] of [
  ["an image", IMAGE, "40x30 255,136,0"],
  ["an image inside a link", LINKED_IMAGE, "40x30 255,136,0"],
  ["a canvas", CANVAS, "50x20 0,136,255"],
  ["an image in a frame from another site", FRAME_IMAGE, "40x30 255,136,0"],
  ["an SVG in a frame from another site, served only to that site,", FRAME_PROTECTED_SVG, "60x24 0,170,68"],
  ["an SVG in a frame from another site that hides the site from the image's server", FRAME_PRIVATE_SVG, "60x24 0,170,68"],
]) {
  test(`Copy image on ${what} puts its full-size pixels on the clipboard, and Paste pastes them`, async ({ launch }) => {
    await browse(launch, async ({ term, screen, choose }) => {
      await withClipboard(async () => {
        await choose(place, "Copy image");
        await screen.waitForText("Image copied");
        await choose(INPUT, "Paste");
        await expect(term).toHaveTitle(`pasted:image/png ${pasted}`);
      });
    });
  }, { timeout: 60000 });
}

test("an image's menu copies its address, saves it and opens it in a new tab", async ({ launch }) => {
  await browse(launch, async ({ term, box, site, screen, imageName, choose }) => {
    await choose(IMAGE, "Copy image address");
    await until(async () => (await term.clipboard()) === `${site.url}/orange.png`, "the image's address on the clipboard");

    const places = [path.join(term.home, "Downloads"), term.home, path.join(os.userInfo().homedir, "Downloads")].map((folder) =>
      path.join(folder, imageName),
    );
    try {
      await choose(IMAGE, "Save image");
      await screen.waitForText(`${imageName} saved`);
      const saved = places.find((place) => fs.existsSync(place));
      expect(fs.readFileSync(saved).equals(ORANGE)).toBe(true);
    } finally {
      for (const place of places) fs.rmSync(place, { force: true });
    }

    await choose(IMAGE, "Open image in new tab");
    await until(async () => {
      const [{ tabs }] = await box.browsers();
      return tabs.length === 2 && tabs[1].active && tabs[1].url === `${site.url}/orange.png`;
    }, "the image open in a new tab");
  });
}, { timeout: 60000 });

test("each kind of target shows only the items that apply to it", async ({ launch }) => {
  await browse(launch, async ({ term, screen, openMenu }) => {
    const shown = async (place, item) => {
      await openMenu(place, item);
      const labels = ["Back", "Open link in new tab", "Save link", "Copy image", "Cut", "Search Google for “pineapple”", "Inspect"];
      const found = labels.filter((label) => screen.latest.nodes.some((node) => node.text === label));
      await term.press("Escape");
      await screen.waitForGone("Inspect");
      return found;
    };
    expect(await shown(BLANK, "Back")).toEqual(["Back", "Inspect"]);
    expect(await shown(IMAGE, "Copy image")).toEqual(["Copy image", "Inspect"]);
    expect(await shown(LINKED_IMAGE, "Copy image")).toEqual(["Open link in new tab", "Save link", "Copy image", "Inspect"]);
    expect(await shown(LINK, "Save link")).toEqual(["Open link in new tab", "Save link", "Inspect"]);
    expect(await shown(FRAME_CANVAS, "Back")).toEqual(["Back", "Inspect"]);
    expect(await shown(INPUT, "Cut")).toEqual(["Cut", "Inspect"]);
    await term.dblclick(WORD);
    expect(await shown(WORD, "Search Google for “pineapple”")).toEqual(["Search Google for “pineapple”", "Inspect"]);
    await term.dblclick(WORD);
    expect(await shown(IMAGE, "Copy image")).toEqual(["Copy image", "Inspect"]);
  });
}, { timeout: 60000 });

test("Select all, Cut and Paste edit a text field", async ({ launch }) => {
  await browse(launch, async ({ term, choose }) => {
    await choose(INPUT, "Select all");
    await withClipboard(async () => {
      await choose(INPUT, "Cut");
      await expect(term).toHaveTitle("typed:");
      expect(await term.clipboard()).toBe("editable");
      await choose(INPUT, "Paste");
      await expect(term).toHaveTitle("typed:editable");
    });
  });
}, { timeout: 60000 });

async function agentBridge() {
  const received = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      received.push({ path: request.url, authorization: request.headers.authorization, ...JSON.parse(body) });
      response.writeHead(200).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    next: () => until(() => received.shift(), "the browser to send the selection to the agent"),
    close: () => server.close(),
  };
}

test("send to agent posts the picked element and a screenshot of it to the agent bridge", async ({ launch }) => {
  const bridge = await agentBridge();
  const box = sandbox();
  const screenSocket = screenSocketPath();
  const screen = new Screen(screenSocket);
  let screenshot = null;
  try {
    const term = box.open(launch, [GRAB_PAGE], {
      env: {
        TERMINAL_BROWSER_AGENT_BRIDGE: bridge.url,
        TERMINAL_BROWSER_AGENT_TOKEN: "secret",
        PIXEL_SCREEN_SOCKET: screenSocket,
      },
    });
    await expect(term).toHaveTitle(/^grab off$/, { timeout: 60000 });

    await term.press("ctrl+g");
    await expect(term).toHaveTitle(/^grab on/);
    await term.move(GRAB_BUTTON);
    await expect(term).toHaveTitle(/^grab on button$/);
    const sent = await withClipboard(async () => {
      await term.click(GRAB_BUTTON);
      const next = await bridge.next();
      await screen.waitForText("Sent to agent");
      return next;
    });
    screenshot = sent.screenshot;
    expect(sent.path).toBe("/agent-text");
    expect(sent.authorization).toBe("Bearer secret");
    expect(sent.text).toBe("[<button>Pick me</button> selector: html > body > button]");
    expect(readPng(screenshot).hex(0.1, 0.5)).toBe("#ffff00");
    await expect(term).toHaveTitle(/^grab off$/);

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    screen.close();
    bridge.close();
    if (screenshot) fs.rmSync(screenshot, { force: true });
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    await box.cleanup();
  }
});

test("the screenshot sent to the agent shows the picked element on a scrolled and zoomed page", async ({ launch }) => {
  const bridge = await agentBridge();
  const box = sandbox();
  let screenshot = null;
  try {
    const term = box.open(launch, [GRAB_SCROLLED_PAGE], {
      env: { TERMINAL_BROWSER_AGENT_BRIDGE: bridge.url, TERMINAL_BROWSER_AGENT_TOKEN: "secret" },
    });
    await expect(term).toHaveTitle(/^grab off, normal size$/, { timeout: 60000 });
    await term.press("ctrl+=");
    await expect(term).toHaveTitle(/^grab off, zoomed$/);

    await term.press("ctrl+g");
    await expect(term).toHaveTitle(/^grab on/);
    await term.move(GRAB_SCROLLED_BUTTON);
    await expect(term).toHaveTitle(/^grab on button/);
    await term.click(GRAB_SCROLLED_BUTTON);
    screenshot = (await bridge.next()).screenshot;

    const png = readPng(screenshot);
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]];
    expect(corners.map(([x, y]) => png.hex(x, y))).toEqual(corners.map(() => "#ff00ff"));
    const insideCorners = [[0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95]];
    expect(insideCorners.map(([x, y]) => png.hex(x, y))).toEqual(insideCorners.map(() => "#ffff00"));

    await term.press("ctrl+q");
    await expect(term).toHaveExited({ code: 0 });
  } finally {
    bridge.close();
    if (screenshot) fs.rmSync(screenshot, { force: true });
    await box.cleanup();
  }
});
