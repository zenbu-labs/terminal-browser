import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "unfocused-hover");
const DRAFTS = { col: 20, row: 5 };
const SENT = { col: 20, row: 7 };

function open(launch, env = {}) {
  return launch(["node", PIXEL, APP], { cols: 80, rows: 16, isolate: true, timeout: 15000, env });
}

async function quit(term) {
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
}

test("by default, nothing is hovered while the terminal is not focused", async ({ launch }) => {
  const term = open(launch);
  await expect(term).toHaveTitle(/hovered:none/);
  await term.move(DRAFTS);
  await expect(term).toHaveTitle(/hovered:drafts/);
  await term.focus(false);
  await expect(term).toHaveTitle(/hovered:none/);
  await term.move(SENT);
  await term.focus(true);
  await expect(term).toHaveTitle(/hovered:sent/);
  await quit(term);
});

test("with focus click on, hover follows the pointer while the terminal is not focused", async ({ launch }) => {
  const term = open(launch, { FOCUS_CLICK: "on" });
  await expect(term).toHaveTitle(/hovered:none/);
  await term.focus(false);
  await term.move(DRAFTS);
  await expect(term).toHaveTitle(/hovered:drafts/);
  await quit(term);
});

test("an app can keep hover on while the terminal is not focused without focus click", async ({ launch }) => {
  const term = open(launch, { UNFOCUSED_HOVER: "on" });
  await expect(term).toHaveTitle(/hovered:none/);
  await term.focus(false);
  await term.move(DRAFTS);
  await expect(term).toHaveTitle(/hovered:drafts/);
  await quit(term);
});

test("an app can turn hover off while the terminal is not focused even with focus click on", async ({ launch }) => {
  const term = open(launch, { FOCUS_CLICK: "on", UNFOCUSED_HOVER: "off" });
  await expect(term).toHaveTitle(/hovered:none/);
  await term.move(DRAFTS);
  await expect(term).toHaveTitle(/hovered:drafts/);
  await term.focus(false);
  await expect(term).toHaveTitle(/hovered:none/);
  await term.move(SENT);
  await term.focus(true);
  await expect(term).toHaveTitle(/hovered:sent/);
  await quit(term);
});
