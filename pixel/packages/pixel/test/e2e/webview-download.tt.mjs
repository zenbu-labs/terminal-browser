import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "testingterm";

const PACKAGE = path.resolve(import.meta.dirname, "../..");
const APP = path.resolve(import.meta.dirname, "webview-download");

const DOWNLOAD = `
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "..");
fs.appendFileSync(path.join(root, "downloads"), "started\\n");
while (!fs.existsSync(path.join(root, "answer"))) await new Promise((resolve) => setTimeout(resolve, 20));
const answer = fs.readFileSync(path.join(root, "answer"), "utf8");
if (answer !== "ok") {
  process.stderr.write(answer);
  process.exit(1);
}
fs.symlinkSync(${JSON.stringify(path.join(PACKAGE, "electron/dist"))}, path.join(root, "electron/dist"));
`;

function open(launch, args) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pixel-engine-")));
  const pixel = path.join(dir, "node_modules/@zenbu-labs/pixel");
  fs.mkdirSync(path.join(pixel, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(pixel, "electron"));
  fs.cpSync(path.join(PACKAGE, "dist"), path.join(pixel, "dist"), { recursive: true });
  fs.copyFileSync(path.join(PACKAGE, "package.json"), path.join(pixel, "package.json"));
  fs.symlinkSync(path.join(PACKAGE, "node_modules"), path.join(pixel, "node_modules"));
  fs.symlinkSync(path.join(PACKAGE, "node_modules/react"), path.join(dir, "node_modules/react"));
  fs.writeFileSync(path.join(pixel, "scripts/download-engine.mjs"), DOWNLOAD);
  const app = path.join(dir, "app");
  fs.cpSync(APP, app, { recursive: true });
  const env = { PIXEL_ELECTRON_APP: "", PIXEL_RENDERER: "cells" };
  const term = launch(["node", path.join(pixel, "dist/bin.js"), ...args, app], { cols: 110, rows: 24, isolate: true, timeout: 8000, env });
  return {
    term,
    answer: (text) => fs.writeFileSync(path.join(pixel, "answer"), text),
    retry: () => fs.unlinkSync(path.join(pixel, "answer")),
    downloads: () => fs.existsSync(path.join(pixel, "downloads")) ? fs.readFileSync(path.join(pixel, "downloads"), "utf8").split("\n").length - 1 : 0,
  };
}

test("pixel dev downloads the engine once while the app keeps running, then opens the pages", async ({ launch }) => {
  const { term, answer, downloads } = open(launch, ["dev"]);
  await expect(term).toHaveText("Downloading browser engine...");
  await term.type("abc");
  await expect(term).toHaveText("Key presses: 3");
  answer("ok");
  await expect(term).toHaveTitle(/page:second script:42 failure:none/, { timeout: 30000 });
  await expect(term).not.toHaveText("Downloading browser engine...");
  expect(downloads()).toBe(1);
});

test("a failed download shows its error and the next WebView tries again", async ({ launch }) => {
  const { term, answer, retry, downloads } = open(launch, ["dev"]);
  await expect(term).toHaveText("Downloading browser engine...");
  answer("The server did not answer");
  await expect(term).toHaveText("The server did not answer");
  await expect(term).toHaveTitle(/script:The server did not answer failure:The server did not answer/);
  retry();
  await term.press("v");
  await expect(term).not.toHaveText("The server did not answer");
  await term.press("v");
  await expect(term).toHaveText("Downloading browser engine...");
  answer("ok");
  await expect(term).toHaveTitle(/page:second script:42/, { timeout: 30000 });
  expect(downloads()).toBe(2);
});

test("closing a WebView while the engine downloads does not open its page", async ({ launch }) => {
  const { term, answer } = open(launch, ["dev"]);
  await expect(term).toHaveText("Downloading browser engine...");
  await term.press("v");
  await expect(term).toHaveTitle(/script:The page was closed/);
  await term.press("v");
  answer("ok");
  await expect(term).toHaveTitle(/page:second script:42/, { timeout: 30000 });
});

test("pixel without dev reports a missing engine and never downloads", async ({ launch }) => {
  const { term, downloads } = open(launch, []);
  await expect(term).toHaveText("The browser engine is missing");
  await expect(term).toHaveTitle(/failure:The browser engine is missing/);
  await term.press("a");
  await expect(term).toHaveText("Key presses: 1");
  expect(downloads()).toBe(0);
});
