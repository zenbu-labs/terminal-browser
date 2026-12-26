import path from "node:path";
import { test, expect } from "testingterm";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "copy");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(launch) {
  const term = launch(["node", PIXEL, APP], { cols: 80, rows: 20, isolate: true, timeout: 30000 });
  await expect(term).toHaveTitle(/lines:\d+,\d+,\d+,\d+ \d+,\d+,\d+,\d+/, { timeout: 20000 });
  const { padding } = await term.info();
  const { title } = await term.screen();
  const [first, second] = [...title.matchAll(/(\d+),(\d+),(\d+),(\d+)/g)].map((m) => m.slice(1).map(Number));
  const on = ([x, y, , h]) => (dx) => ({ x: padding + x + dx, y: padding + y + h / 2 });
  return { term, first: on(first), second: on(second) };
}

test("with copyOnSelect, releasing a mouse selection copies it once and fires onCopy once", async ({ launch }) => {
  const { term, first, second } = await open(launch);
  await term.click(first(60));
  await wait(600);
  await expect(term).toHaveTitle(/copies:0 /);
  await term.drag(first(1), second(400), { steps: 8 });
  await expect(term).toHaveTitle(/copies:1 parts:2 text:"hello there\\ngeneral kenobi"/);
  await wait(600);
  await expect(term).toHaveTitle(/copies:1 /);
  await term.dblclick(second(40));
  await expect(term).toHaveTitle(/copies:2 parts:1 text:"general"/);
});

test("copyOnSelect turned off at runtime stops copying on release, and turned on again copies", async ({ launch }) => {
  const { term, first, second } = await open(launch);
  await term.press("t");
  await expect(term).toHaveTitle(/^on:false /);
  await term.drag(first(1), second(400), { steps: 8 });
  await wait(600);
  await expect(term).toHaveTitle(/copies:0 /);
  await term.press("t");
  await expect(term).toHaveTitle(/^on:true /);
  await term.drag(first(1), first(60), { steps: 8 });
  await expect(term).toHaveTitle(/copies:1 parts:1 text:"hell/);
});
