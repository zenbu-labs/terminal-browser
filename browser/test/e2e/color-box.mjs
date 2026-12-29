import { readPng } from "../../../pixel/packages/pixel/test/e2e/png.mjs";

const SOLID_PX = 6;

const SLACK = 6;

export async function colorBox(term, color, { top = 0, bottom = Infinity, left = 0 } = {}) {
  const shot = readPng((await term.screenshot({ name: "find" })).path);
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const matches = (x, y) =>
    Math.abs(shot.channelAt(x, y, 0) - red) <= SLACK &&
    Math.abs(shot.channelAt(x, y, 1) - green) <= SLACK &&
    Math.abs(shot.channelAt(x, y, 2) - blue) <= SLACK;
  let box = null;
  for (let y = top; y < Math.min(bottom, shot.height) - SOLID_PX; y += 2) {
    for (let x = left; x < shot.width - SOLID_PX; x += 2) {
      const [right, below] = [x + SOLID_PX, y + SOLID_PX];
      if (!matches(x, y) || !matches(right, below) || !matches(right, y) || !matches(x, below)) continue;
      box = box
        ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, right), y1: Math.max(box.y1, below) }
        : { x0: x, y0: y, x1: right, y1: below };
    }
  }
  return box && { ...box, cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, w: box.x1 - box.x0, h: box.y1 - box.y0 };
}
