import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng } from "../e2e/png.mjs";
import { Screen, screenSocketPath } from "../e2e/screen.mjs";

const PACKAGES = path.resolve(import.meta.dirname, "../../..");
const PLATFORM = `${process.platform}-${process.arch}`;
const NATIVE = path.join(PACKAGES, "native", PLATFORM);

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pixel-package-")));
const packs = path.join(work, "packs");
const app = path.join(work, "app");
process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }));

function run(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function pack(dir) {
  const name = run("npm", ["pack", "--silent", "--pack-destination", packs], dir).trim().split("\n").pop();
  return path.join(packs, name);
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("the packed packages install into a fresh create-pixel app", async () => {
  fs.mkdirSync(packs, { recursive: true });
  const pixel = pack(path.join(PACKAGES, "pixel"));
  const native = pack(NATIVE);
  const create = pack(path.join(PACKAGES, "create-pixel"));

  run("npm", ["exec", "--yes", `--package=${create}`, "--", "create-pixel", "app", "--no-install", "--no-interactive"], work);
  const manifestPath = path.join(app, "package.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.name = "sample-tool";
  manifest.dependencies["@zenbu-labs/pixel"] = `file:${pixel}`;
  manifest.dependencies[`@zenbu-labs/pixel-native-${PLATFORM}`] = `file:${native}`;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  run("npm", ["install", "--no-audit", "--no-fund"], app);

  const installed = path.join(app, "node_modules/@zenbu-labs");
  expect(sha256(path.join(installed, `pixel-native-${PLATFORM}/pixel.node`))).toBe(sha256(path.join(NATIVE, "pixel.node")));
  expect(fs.existsSync(path.join(installed, "pixel/electron/dist"))).toBe(false);
}, { timeout: 300000 });

async function drawnPixels(term, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let drawn = 0;
  do {
    const shot = readPng((await term.screenshot({ name: "app" })).path);
    const background = shot.hex(0.01, 0.01);
    drawn = 0;
    for (let y = 0; y < 60; y++) {
      for (let x = 0; x < 100; x++) if (shot.hex(x / 99, y / 59) !== background) drawn++;
    }
    if (drawn > 30) return drawn;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  return drawn;
}

async function verifyApp(launch, command, cwd, env = {}) {
  const screenSocket = screenSocketPath();
  const screen = new Screen(screenSocket);
  const term = launch(command, {
    cwd,
    cols: 100,
    rows: 30,
    env: { ...env, PIXEL_SCREEN_SOCKET: screenSocket },
    timeout: 15000,
  });
  try {
    await screen.waitForText("ctrl+c to quit", 60000);
    await screen.waitForText("Docs →");

    expect(await drawnPixels(term)).toBeGreaterThan(30);

    await term.press("ctrl+c");
    await expect(term).toHaveExited({ code: 0 });
    const after = await term.screen();
    expect(after.altScreen).toBe(false);
    expect(after.mouseTracking).toBe(false);
  } finally {
    screen.close();
    fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
  }
}

const SAMPLE = `Go:

\`\`\`go
func greet() string { return "hi" }
\`\`\`

Swift:

\`\`\`swift
func greet() -> String { return "hi" }
\`\`\``;

test("an app gets colors only for the languages it loads", async ({ launch }) => {
  const project = path.join(work, "languages app");
  fs.mkdirSync(packs, { recursive: true });
  fs.mkdirSync(project);
  const languages = path.join(PACKAGES, "languages");
  const packed = (dir) => `file:${pack(dir)}`;
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({
    name: "languages-app",
    main: "main.js",
    dependencies: {
      "@zenbu-labs/pixel": packed(path.join(PACKAGES, "pixel")),
      [`@zenbu-labs/pixel-native-${PLATFORM}`]: packed(NATIVE),
      "@zenbu-labs/pixel-languages": packed(path.join(languages, "core")),
      [`@zenbu-labs/pixel-languages-${PLATFORM}`]: packed(path.join(languages, PLATFORM)),
      react: "~19.2.0",
    },
  }));
  fs.writeFileSync(path.join(project, "main.js"), `
const { createElement } = require("react");
const { Box, Markdown, Text, createRoot, loadLanguages } = require("@zenbu-labs/pixel");
if (process.env.LANGUAGES) loadLanguages(process.env.LANGUAGES.split(","));
const root = createRoot({ onKey: (event) => event.key === "c" && event.mods.ctrl && root.stop() });
const theme = { fg: "#dddddd", muted: "#888888", link: "#88aaff", inlineCode: "#dddddd", codeBg: "#222222", separator: "#444444", syntax: { keyword: "#ff0000", string: "#00ff00" } };
root.render(createElement(Box, { style: { flexDirection: "column", padding: 20 } }, createElement(Markdown, { text: ${JSON.stringify(SAMPLE)}, theme, rem: 28 }), createElement(Text, { style: { color: "#dddddd" } }, "ready")));
`);
  run("npm", ["install", "--no-audit", "--no-fund"], project);

  const reds = async (name, env) => {
    const screenSocket = screenSocketPath();
    const screen = new Screen(screenSocket);
    const term = launch([path.join(project, "node_modules/.bin/pixel"), "."], { cwd: project, cols: 80, rows: 20, env: { ...env, PIXEL_SCREEN_SOCKET: screenSocket }, timeout: 30000 });
    try {
      await screen.waitForText("ready", 60000);
      await drawnPixels(term);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const shot = readPng((await term.screenshot({ name })).path);
      const rows = new Set();
      for (let y = 0; y < 300; y++) for (let x = 0; x < 200; x++) if (/^#f[0-9a-f]0[0-9a-f]0[0-9a-f]$/i.test(shot.hex(x / 400, y / 299))) rows.add(Math.round((y / 299) * 20));
      await term.press("ctrl+c");
      await expect(term).toHaveExited({ code: 0 });
      return rows;
    } finally {
      screen.close();
      fs.rmSync(path.dirname(screenSocket), { recursive: true, force: true });
    }
  };
  const none = await reds("no-languages", {});
  const go = await reds("go", { LANGUAGES: "go" });
  const both = await reds("go-and-swift", { LANGUAGES: "go,swift" });
  expect(none.size).toBe(0);
  expect(go.size).toBeGreaterThan(0);
  expect(both.size).toBeGreaterThan(go.size);
}, { timeout: 300000 });

test("the app draws and quits cleanly", async ({ launch }) => {
  await verifyApp(launch, ["npm", "run", "dev"], app);
}, { timeout: 120000 });

test("the app draws its wordmark in half blocks without graphics", async ({ launch }) => {
  const term = launch(["npm", "run", "dev"], { cwd: app, cols: 100, rows: 30, env: { PIXEL_RENDERER: "cells" }, timeout: 60000 });
  await term.waitForText("ctrl+c to quit");
  for (const row of ["▀            █", "█▀▀█ █ ▀▄ ▄▀ █▀▀█ █", "█  █ █  ▄▀▄  █▀▀▀ █", "█▀▀▀ ▀ ▀   ▀ ▀▀▀▀ ▀▀"]) await term.waitForText(row);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
}, { timeout: 120000 });

test("the extracted app runs on its own Node without a browser", async ({ launch }) => {
  run("npm", ["run", "bundle"], app);
  const destination = path.join(work, "standalone app");
  fs.mkdirSync(destination);
  run("tar", ["-xzf", path.join(app, `sample-tool-${PLATFORM}.tar.gz`)], destination);
  const root = path.join(destination, "sample-tool");
  expect(fs.existsSync(path.join(root, "node_modules/@zenbu-labs/pixel/electron/dist"))).toBe(false);
  expect(fs.existsSync(path.join(root, "bin/node.LICENSE"))).toBe(true);
  const tools = path.join(work, "tools");
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, "node"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
  await verifyApp(launch, [path.join(root, "run")], work, {
    PATH: `${tools}:${process.env.PATH}`,
    XDG_CACHE_HOME: path.join(work, "empty-cache"),
  });
}, { timeout: 300000 });

async function engineMirror() {
  const { config } = JSON.parse(fs.readFileSync(path.join(PACKAGES, "pixel/package.json"), "utf8"));
  const release = `https://github.com/zenbu-labs/terminal-browser/releases/download/electron-v${config.electron}`;
  let waiting = [];
  let requests = 0;
  const server = http.createServer((request, response) => {
    const page = /^\/(first|second)$/.exec(request.url)?.[1];
    if (page) {
      response.writeHead(200, { "content-type": "text/html" }).end(`<title>${page} page</title><h1>${page} page</h1>`);
      return;
    }
    if (request.url === "/favicon.ico") {
      response.writeHead(404).end();
      return;
    }
    requests++;
    waiting.push({ url: request.url, response });
    flush();
  });
  let mode = "hold";
  function flush() {
    if (mode === "hold") return;
    for (const { url, response } of waiting.splice(0)) {
      if (mode === "fail") response.writeHead(503).end();
      else response.writeHead(302, { location: release + url }).end();
    }
  }
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests: () => requests,
    set(next) {
      mode = next;
      flush();
    },
    close: () => server.close(),
  };
}

test("a bundled app without the browser engine installs it as an add-on", async ({ launch }) => {
  fs.cpSync(path.resolve(PACKAGES, "../examples/optional-webview/src"), path.join(app, "src"), { recursive: true });
  run("npm", ["run", "bundle"], app);
  const destination = path.join(work, "add-on app");
  fs.mkdirSync(destination);
  run("tar", ["-xzf", path.join(app, `sample-tool-${PLATFORM}.tar.gz`)], destination);
  const root = path.join(destination, "sample-tool");
  const engine = path.join(root, "node_modules/@zenbu-labs/pixel/electron/dist");
  expect(fs.existsSync(engine)).toBe(false);

  const mirror = await engineMirror();
  const options = {
    cwd: work,
    cols: 140,
    rows: 24,
    timeout: 15000,
    env: { PIXEL_RENDERER: "cells", PIXEL_ELECTRON_APP: "", PIXEL_ELECTRON_MIRROR: mirror.url, XDG_CACHE_HOME: path.join(work, "add-on-cache") },
  };
  const command = [path.join(root, "run"), `${mirror.url}/first`, `${mirror.url}/second`];
  try {
    const term = launch(command, options);
    await expect(term).toHaveText("Install add-on");
    expect(mirror.requests()).toBe(0);

    await term.getByText("Install add-on").click();
    await expect(term).toHaveText("Installing...");
    mirror.set("fail");
    await expect(term).toHaveText("Try again");
    await expect(term).toHaveText("503");
    expect(fs.existsSync(engine)).toBe(false);

    mirror.set("hold");
    await term.getByText("Try again").click();
    await expect(term).toHaveText("Installing...");
    await term.getByText("/second").click();
    mirror.set("redirect");
    await expect(term).toHaveTitle("second page", { timeout: 90000 });
    await term.getByText("/first").click();
    await expect(term).toHaveTitle("first page");
    await term.press("ctrl+c");
    await expect(term).toHaveExited({ code: 0 });

    const requests = mirror.requests();
    const again = launch(command, options);
    await expect(again).toHaveTitle("first page");
    await expect(again).not.toHaveText("Install add-on");
    expect(mirror.requests()).toBe(requests);
    await again.press("ctrl+c");
    await expect(again).toHaveExited({ code: 0 });
  } finally {
    mirror.close();
  }
}, { timeout: 300000 });
