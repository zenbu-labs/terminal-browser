import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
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
  fs.mkdirSync(packs);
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
