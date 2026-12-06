import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { readPng } from "./png.mjs";

const PIXEL = path.resolve(import.meta.dirname, "../../dist/bin.js");
const APP = path.resolve(import.meta.dirname, "shaders");

const rectOf = (title, name) => {
  const [x, y, w, h] = new RegExp(`\\b${name}:(\\d+),(\\d+),(\\d+),(\\d+)`).exec(title).slice(1).map(Number);
  return { x, y, w, h };
};

const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const dark = (hex) => channels(hex).every((v) => v < 24);
const near = (hex, wanted, tolerance = 24) => channels(hex).every((v, i) => Math.abs(v - channels(wanted)[i]) <= tolerance);

async function open(launch) {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 30000 });
  await expect(term).toHaveTitle(/burst:\d+,\d+,\d+,\d+ .*card:\d+/, { timeout: 20000 });
  const { padding } = await term.info();
  return { term, padding };
}

// The title changes before the frame that goes with it reaches the screen, so wait until two shots in a row match.
async function step(term, key, time) {
  await term.press(key);
  await expect(term).toHaveTitle(new RegExp(`^t:${time} `));
  await term.waitForStable(300);
  const { title } = await term.screen();
  let shot = fs.readFileSync((await term.screenshot({ name: `t-${time}` })).path);
  for (let tries = 0; tries < 20; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const next = fs.readFileSync((await term.screenshot({ name: `t-${time}` })).path);
    if (next.equals(shot)) break;
    shot = next;
  }
  return { title, shot: readPng((await term.screenshot({ name: `t-${time}` })).path) };
}

function pixels(shot, padding, rect) {
  const out = [];
  for (let y = 0; y < rect.h; y++) for (let x = 0; x < rect.w; x++) out.push(shot.hexAt(padding + rect.x + x, padding + rect.y + y));
  return out;
}

test("a span burst starts at its landing point and at its end time is the plain text, pixel for pixel", async ({ launch }) => {
  const { term, padding } = await open(launch);
  const start = await step(term, "0", 0);
  const burst = rectOf(start.title, "burst");
  const drawn = pixels(start.shot, padding, burst);
  const red = drawn.map((hex, i) => near(hex, "#ff0000") && { x: i % burst.w, y: Math.floor(i / burst.w) }).filter(Boolean);
  expect(red.length).toBeGreaterThan(0);
  expect(drawn.some((hex) => near(hex, "#ffffff", 40))).toBe(false);
  const first = { x: 7, y: burst.h / 2 };
  for (const at of red) expect(Math.abs(at.x - first.x) <= 10 && Math.abs(at.y - first.y) <= 10).toBe(true);

  const end = await step(term, "e", 1000);
  const plain = rectOf(end.title, "plain");
  const ended = (shot) => pixels(shot, padding, { ...rectOf(end.title, "burst"), w: plain.w, h: plain.h });
  let shot = end.shot;
  for (let tries = 0; tries < 50 && JSON.stringify(ended(shot)) !== JSON.stringify(pixels(shot, padding, plain)); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    shot = readPng((await term.screenshot({ name: "t-1000" })).path);
  }
  expect(ended(shot)).toEqual(pixels(shot, padding, plain));

  const back = await step(term, "0", 0);
  expect(pixels(back.shot, padding, burst).filter((hex) => near(hex, "#ff0000")).length).toBe(red.length);
  await term.press("ctrl+c");
  await expect(term).toHaveExited({ code: 0 });
});

test("a recolour changes the colour of the text but not where its ink is", async ({ launch }) => {
  const { term, padding } = await open(launch);
  const { title, shot } = await step(term, "0", 0);
  const plainRect = rectOf(title, "plain");
  const plain = pixels(shot, padding, plainRect);
  const green = pixels(shot, padding, { ...rectOf(title, "green"), w: plainRect.w, h: plainRect.h });
  expect(green.map(dark)).toEqual(plain.map(dark));
  const solid = plain.map((hex, i) => hex === "#ffffff" && green[i]).filter(Boolean);
  expect(solid.length).toBeGreaterThan(20);
  for (const hex of solid) expect(hex).toBe("#00ff00");
  await term.press("ctrl+c");
});

function blueArea(shot, padding, rect) {
  let area = null;
  for (let y = 0; y < rect.h; y++)
    for (let x = 0; x < rect.w; x++)
      if (shot.hexAt(padding + rect.x + x, padding + rect.y + y) === "#0000ff")
        area = area ? { x0: Math.min(area.x0, x), y0: Math.min(area.y0, y), x1: Math.max(area.x1, x), y1: Math.max(area.y1, y) } : { x0: x, y0: y, x1: x, y1: y };
  return area;
}

test("a span shader reading its cells recolours the background behind the letters and leaves the letters alone", async ({ launch }) => {
  const { term, padding } = await open(launch);
  const { title, shot } = await step(term, "0", 0);
  const backed = rectOf(title, "backed");
  const behind = rectOf(title, "behind");
  const plain = pixels(shot, padding, backed);
  const shaded = pixels(shot, padding, { ...behind, w: backed.w, h: backed.h });
  const background = plain.map((hex, i) => hex === "#0000ff" && shaded[i]).filter(Boolean);
  const letters = plain.map((hex, i) => hex === "#ffffff" && shaded[i]).filter(Boolean);
  expect(background.length).toBeGreaterThan(200);
  expect(letters.length).toBeGreaterThan(20);
  for (const hex of background) expect(hex).toBe("#00ff00");
  for (const hex of letters) expect(hex).toBe("#ffffff");
  const area = blueArea(shot, padding, backed);
  const outside = [[area.x0 - 3, area.y0 + 4], [area.x1 + 3, area.y0 + 4], [area.x0 + 4, area.y0 - 3], [area.x0 + 4, area.y1 + 3]];
  for (const [x, y] of outside) expect(shot.hexAt(padding + behind.x + x, padding + behind.y + y)).toBe(shot.hexAt(padding + backed.x + x, padding + backed.y + y));
  await term.press("ctrl+c");
});

test("a span shader can gather its cells with sample to scale the text up about its centre", async ({ launch }) => {
  const { term, padding } = await open(launch);
  const { title, shot } = await step(term, "0", 0);
  const backed = rectOf(title, "backed");
  const zoom = rectOf(title, "zoom");
  const area = blueArea(shot, padding, backed);
  const [w, h] = [area.x1 - area.x0 + 1, area.y1 - area.y0 + 1];
  const plainAt = (x, y) => shot.hexAt(padding + backed.x + area.x0 + x, padding + backed.y + area.y0 + y);
  const zoomAt = (x, y) => shot.hexAt(padding + zoom.x + area.x0 + x, padding + zoom.y + area.y0 + y);
  let same = 0;
  let total = 0;
  let changed = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const from = plainAt(Math.floor(w / 2 + (x - w / 2) / 2), Math.floor(h / 2 + (y - h / 2) / 2));
      total++;
      if (zoomAt(x, y) === from) same++;
      if (zoomAt(x, y) !== plainAt(x, y)) changed++;
    }
  expect(same / total).toBeGreaterThan(0.97);
  expect(changed).toBeGreaterThan(50);
  await term.press("ctrl+c");
});

test("spans in different nodes reading origin draw their stripes on the same window diagonals", async ({ launch }) => {
  const { term, padding } = await open(launch);
  const { title, shot } = await step(term, "0", 0);
  for (const name of ["stripeA", "stripeB"]) {
    const rect = rectOf(title, name);
    let red = 0;
    for (let y = 0; y < rect.h; y++)
      for (let x = 0; x < rect.w; x++) {
        if (shot.hexAt(padding + rect.x + x, padding + rect.y + y) !== "#ff0000") continue;
        red++;
        expect((rect.x + x + rect.y + y) % 40).toBeLessThan(6);
      }
    expect(red).toBeGreaterThan(50);
  }
  await term.press("ctrl+c");
});

test("a span shader with a margin and visible overflow scales its cells past them without cropping", async ({ launch }) => {
  const { term, padding } = await open(launch);
  const { title, shot } = await step(term, "0", 0);
  const backed = rectOf(title, "backed");
  const pop = rectOf(title, "pop");
  const plain = blueArea(shot, padding, backed);
  const grow = 12;
  const scaled = blueArea(shot, padding, { x: pop.x - grow, y: pop.y - grow, w: pop.w + 2 * grow, h: pop.h + 2 * grow });
  const width = (a) => a.x1 - a.x0;
  const height = (a) => a.y1 - a.y0;
  expect(width(scaled)).toBeGreaterThan(width(plain) + 10);
  expect(height(scaled)).toBeGreaterThan(height(plain) + 4);
  await term.press("ctrl+c");
});

test("output outside the nearest clipping box is not drawn", async ({ launch }) => {
  const { term, padding } = await open(launch);
  const { title, shot } = await step(term, "0", 0);
  const clip = rectOf(title, "clip");
  const at = (x, y) => shot.hexAt(padding + x, padding + y);
  for (const [fx, fy] of [[0.02, 0.05], [0.5, 0.5], [0.97, 0.95]]) expect(near(at(clip.x + clip.w * fx, clip.y + clip.h * fy), "#ffff00", 8)).toBe(true);
  for (const [x, y] of [[clip.x - 3, clip.y + 10], [clip.x + 10, clip.y - 3], [clip.x + clip.w + 3, clip.y + 10], [clip.x + 10, clip.y + clip.h + 3]]) expect(dark(at(x, y))).toBe(true);
  await term.press("ctrl+c");
});

test("a box shader moves the box it is on without moving its layout", async ({ launch }) => {
  const { term, padding } = await open(launch);
  const { title, shot } = await step(term, "0", 0);
  const card = rectOf(title, "card");
  const at = (x, y) => shot.hexAt(padding + x, padding + y);
  const mid = card.y + card.h / 2;
  expect(dark(at(card.x + 6, mid))).toBe(true);
  expect(near(at(card.x + 30, mid), "#00aa00", 8)).toBe(true);
  expect(near(at(card.x + card.w + 12, mid), "#00aa00", 8)).toBe(true);
  expect(dark(at(card.x + card.w + 30, mid))).toBe(true);
  await term.press("ctrl+c");
});

test("a running shader reports its end once and then the engine stops drawing", async ({ launch }) => {
  const { term } = await open(launch);
  await term.press("r");
  await expect(term).toHaveTitle(/ ends:1 /, { timeout: 5000 });
  await term.waitForStable(400);
  const frames = async () => {
    await term.press("f");
    await new Promise((resolve) => setTimeout(resolve, 100));
    return Number(/ frames:(\d+) /.exec((await term.screen()).title)[1]);
  };
  const before = await frames();
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(await frames()).toBe(before);
  expect((await term.screen()).title).toMatch(/ ends:1 /);
  await term.press("ctrl+c");
});

for (const capabilities of [undefined, "apple-terminal"]) test(`a shader mounted on an idle app by a timer runs to its end with no other input (${capabilities ?? "graphics"})`, async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 30000, capabilities });
  await expect(term).toHaveTitle(/ bad:/, { timeout: 20000 });
  await term.waitForStable(300);
  await term.press("w");
  await expect(term).toHaveTitle(/ ends:1 /, { timeout: 5000 });
  await term.press("ctrl+c");
});

test("a program with a mistake is a ShaderError with its line and column", async ({ launch }) => {
  const { term } = await open(launch);
  await expect(term).toHaveTitle(/ bad:4:10:TypeMismatch /);
  await term.press("ctrl+c");
});

// testingterm takes at most about 60 frames a second however little each one changes, so this checks that the
// picture keeps up with the terminal at 120 Hz pacing, and how far ahead of a per-pixel gather it is.
test("a copy effect over a screen of text keeps up with the terminal at 120 Hz pacing", async ({ launch }) => {
  const term = launch(["node", PIXEL, APP], { cols: 100, rows: 30, isolate: true, timeout: 60000, env: { BIG_HZ: "120" } });
  await expect(term).toHaveTitle(/burst:\d+/, { timeout: 20000 });
  await term.press("b");
  await expect(term).toHaveTitle(/^big:ready$/);
  await term.waitForStable(500);
  const runs = [];
  for (const [n, key] of ["g", "g", "o"].entries()) {
    await term.press(key);
    await expect(term).toHaveTitle(new RegExp(`^big:\\w+#${n + 1} frames:`), { timeout: 15000 });
    const { title } = await term.screen();
    const [, kind, frames, ms, fps, cpu] = /^big:(\w+)#\d+ frames:(\d+) ms:(\d+) fps:([\d.]+) cpu:(\d+)/.exec(title);
    runs.push({ kind, frames: Number(frames), ms: Number(ms), fps: Number(fps), cpu: Number(cpu) });
    console.log(`${kind}: ${frames} frames in ${ms} ms, ${fps} fps, ${cpu}% cpu`);
    await term.waitForStable(300);
  }
  const picture = Math.max(...runs.filter((r) => r.kind === "picture").map((r) => r.fps));
  const gather = runs.find((r) => r.kind === "gather").fps;
  expect(picture).toBeGreaterThan(20);
  expect(picture).toBeGreaterThan(gather * 3);
  await term.press("ctrl+c");
});
