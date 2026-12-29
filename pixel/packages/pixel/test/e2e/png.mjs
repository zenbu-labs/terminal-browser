import fs from "node:fs";
import zlib from "node:zlib";

export function readPng(file) {
  const bytes = fs.readFileSync(file);
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const data = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[body[9]];
      // fixme: placeholder copy
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error(`${file}: unsupported png layout`);
    }
    if (type === "IDAT") data.push(body);
    offset += 12 + length;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  const blank = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const above = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : blank;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? out[x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = above[x];
      else if (filter === 3) predictor = (left + above[x]) >> 1;
      else if (filter === 4) predictor = paeth(left, above[x], x >= channels ? above[x - channels] : 0);
      out[x] = (line[x] + predictor) & 0xff;
    }
  }
  return {
    width,
    height,
    channelAt(x, y, channel) {
      return pixels[y * stride + x * channels + channel];
    },
    hex(fx, fy) {
      return this.hexAt(Math.floor(fx * (width - 1)), Math.floor(fy * (height - 1)));
    },
    hexAt(x, y) {
      const i = Math.round(y) * stride + Math.round(x) * channels;
      return "#" + [...pixels.subarray(i, i + 3)].map((v) => v.toString(16).padStart(2, "0")).join("");
    },
  };
}

function distance(a, b) {
  return Math.max(...[1, 3, 5].map((at) => Math.abs(parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16))));
}

export async function waitForPixels(term, expected, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let seen = [];
  const matches = () => seen.every((color, i) => distance(color, expected[i].color) <= (expected[i].tolerance ?? 0));
  while (Date.now() < deadline) {
    const shot = readPng((await term.screenshot({ name: "color" })).path);
    seen = expected.map(({ x, y }) => shot.hexAt(x, y));
    if (matches()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const wrong = expected
    .map(({ x, y, color }, i) => `${color} at ${Math.round(x)},${Math.round(y)} (saw ${seen[i]})`)
    .filter((_, i) => distance(seen[i], expected[i].color) > (expected[i].tolerance ?? 0));
  // fixme: placeholder copy
  throw new Error(`expected ${wrong.join(", ")} on the screen`);
}

function paeth(left, up, upLeft) {
  const p = left + up - upLeft;
  const toLeft = Math.abs(p - left);
  const toUp = Math.abs(p - up);
  const toUpLeft = Math.abs(p - upLeft);
  if (toLeft <= toUp && toLeft <= toUpLeft) return left;
  return toUp <= toUpLeft ? up : upLeft;
}

export async function waitForColors(term, expected, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let seen = [];
  while (Date.now() < deadline) {
    const shot = readPng((await term.screenshot({ name: "color" })).path);
    seen = expected.map(([at]) => shot.hex(at.x, at.y));
    if (seen.every((color, i) => color === expected[i][1])) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const wrong = expected
    .map(([at, color], i) => `${color} at ${at.x},${at.y} (saw ${seen[i]})`)
    .filter((_, i) => seen[i] !== expected[i][1]);
  // fixme: placeholder copy
  throw new Error(`expected ${wrong.join(", ")} on the screen`);
}

export function waitForColor(term, at, color, timeout = 10000) {
  return waitForColors(term, [[at, color]], timeout);
}

export async function waitForColorGone(term, at, color, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const shot = readPng((await term.screenshot({ name: "color" })).path);
    if (shot.hex(at.x, at.y) !== color) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // fixme: placeholder copy
  throw new Error(`expected a color other than ${color} at ${at.x},${at.y} on the screen`);
}

export async function waitForColorInColumn(term, x, color, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const shot = readPng((await term.screenshot({ name: "color" })).path);
    for (let y = 0.1; y < 0.98; y += 0.02) if (shot.hex(x, y) === color) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // fixme: placeholder copy
  throw new Error(`expected ${color} somewhere down the screen at x ${x}`);
}
