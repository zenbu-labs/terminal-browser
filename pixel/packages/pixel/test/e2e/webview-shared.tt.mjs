import path from "node:path";
import { test, expect } from "testingterm";
import { waitForColors } from "./png.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "webview-shared");
const PAGE = "#205030";
const EMPTY = "#5a1e1e";
const PLACEHOLDER = "#785a14";
const LEFT = { x: 0.03, y: 0.05 };
const RIGHT = { x: 0.97, y: 0.05 };
const BOTTOM = { x: 0.5, y: 0.95 };

async function open(launch) {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 10000 });
  await expect(term).toHaveTitle(/card\[load:\w+ clicks:0/, { timeout: 30000 });
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, EMPTY]]);
  const load = /card\[load:(\w+)/.exec((await term.screen()).title)[1];
  await term.click({ x: 100, y: 60 });
  await expect(term).toHaveTitle(new RegExp(`card\\[load:${load} clicks:1`));
  return { term, load };
}

test("a page moves to the newest view with its id and back without loading again", async ({ launch }) => {
  const { term, load } = await open(launch);
  await term.press("a");
  await expect(term).toHaveTitle(/keys:a /);

  await term.press("F2");
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, PAGE], [BOTTOM, PAGE]]);
  await expect(term).toHaveTitle(new RegExp(`full\\[load:${load} clicks:1 keys:a `));
  await term.press("b");
  await expect(term).toHaveTitle(new RegExp(`full\\[load:${load} clicks:1 keys:ab `));
  await term.press("F5");
  await expect(term).toHaveTitle(new RegExp(`script:load:${load}`));

  await term.press("F2");
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, EMPTY]]);
  await expect(term).toHaveTitle(new RegExp(`card\\[load:${load} clicks:1 keys:ab `));
  await term.press("c");
  await expect(term).toHaveTitle(new RegExp(`card\\[load:${load} clicks:1 keys:abc `));
});

test("a page keeps running when one view replaces another", async ({ launch }) => {
  const { term, load } = await open(launch);
  await term.press("F4");
  await waitForColors(term, [[LEFT, EMPTY], [RIGHT, PAGE]]);
  await term.press("a");
  await expect(term).toHaveTitle(new RegExp(`card\\[load:${load} clicks:1 keys:a .* at:right`));
});

test("a hidden view gives its page to the view that is still on screen", async ({ launch }) => {
  const { term, load } = await open(launch);
  await term.press("F2");
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, PAGE]]);
  await term.press("F3");
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, EMPTY]]);
  await term.press("F3");
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, PAGE]]);
  await expect(term).toHaveTitle(new RegExp(`full\\[load:${load} clicks:1`));
});

test("a page closes when no view with its id is left", async ({ launch }) => {
  const { term, load } = await open(launch);
  await term.press("F2");
  await waitForColors(term, [[RIGHT, PAGE]]);
  await term.press("F1");
  await expect(term).toHaveTitle(/at:none open:true/);
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, PAGE]]);
  await term.press("F2");
  await waitForColors(term, [[LEFT, EMPTY], [RIGHT, EMPTY]]);
  await term.press("F1");
  await expect(term).toHaveTitle(new RegExp(`card\\[load:(?!${load})\\w+ clicks:0`));
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, EMPTY]]);
});

test("a view draws its placeholder, never the page at its old size, until the page has resized", async ({ launch }) => {
  const { term, load } = await open(launch);
  await term.press("F6");
  await expect(term).toHaveTitle(/script:slow/);
  await term.press("F2");
  await waitForColors(term, [[LEFT, PLACEHOLDER], [RIGHT, PLACEHOLDER], [BOTTOM, PLACEHOLDER]], 1200);
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, PAGE], [BOTTOM, PAGE]]);
  await expect(term).toHaveTitle(new RegExp(`full\\[load:${load} clicks:1`));
  await term.press("F2");
  await waitForColors(term, [[LEFT, EMPTY], [RIGHT, EMPTY]], 1200);
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, EMPTY]]);
});

test("DevTools keeps the keyboard when its page moves", async ({ launch }) => {
  const { term, load } = await open(launch);
  const width = /width:(\d+)/.exec((await term.screen()).title)[1];
  await term.press("F12");
  await expect(term).toHaveTitle(new RegExp(`card\\[load:${load} clicks:1 keys: width:(?!${width}\\])`));
  await term.press("F4");
  await waitForColors(term, [[LEFT, EMPTY]]);
  await expect(term).toHaveTitle(/at:right/);
  await term.press("a");
  await term.press("F12");
  await expect(term).toHaveTitle(new RegExp(`card\\[load:${load} clicks:1 keys: width:${width}\\]`));
  await term.press("b");
  await expect(term).toHaveTitle(new RegExp(`card\\[load:${load} clicks:1 keys:b `));
});

test("two views that mount together share one page and show it once", async ({ launch }) => {
  const { term, load } = await open(launch);
  await term.press("F1");
  await waitForColors(term, [[LEFT, EMPTY], [RIGHT, EMPTY]]);
  await term.press("F7");
  await expect(term).toHaveTitle(new RegExp(`full\\[load:(?!${load})\\w+ clicks:0`));
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, PAGE], [BOTTOM, PAGE]]);
  const second = /full\[load:(\w+)/.exec((await term.screen()).title)[1];
  await term.press("F2");
  await waitForColors(term, [[LEFT, PAGE], [RIGHT, EMPTY]]);
  await expect(term).toHaveTitle(new RegExp(`card\\[load:${second} clicks:0`));
});
