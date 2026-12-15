const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const entry = process.env.BENCH_PIXEL || require.resolve("@zenbu-labs/pixel");
const pixel = require(entry);
const React = require(require.resolve("react", { paths: [path.dirname(entry)] }));
const h = React.createElement;

function runtime() {
  const native = require.resolve(`@zenbu-labs/pixel-native-${process.platform}-${process.arch}/pixel.node`, { paths: [path.dirname(entry)] });
  const react = require.resolve("react/package.json", { paths: [path.dirname(entry)] });
  return {
    electron: process.versions.electron ?? null,
    execPath: process.execPath,
    pixel: fs.realpathSync(entry),
    native: fs.realpathSync(native),
    nativeSha256: crypto.createHash("sha256").update(fs.readFileSync(native)).digest("hex"),
    react: `${fs.realpathSync(react)}@${JSON.parse(fs.readFileSync(react, "utf8")).version}`,
  };
}

let reporting = true;
let title = null;

function scrolled(event) {
  if (!reporting || !title) return;
  title(`bench:ready ▪ scroll:${Math.round(event.offset)} ▪ max:${Math.round(event.max)}`);
}

function start(App, options = {}) {
  let root = null;
  let begin = null;
  const counters = async () => (options.collect ? await options.collect() : {});
  const go = async () => {
    reporting = false;
    begin = { at: Date.now(), counters: await counters() };
    root.startProfile();
    root.setTitle("bench:profiling");
  };
  const stop = async () => {
    const end = await counters();
    const profile = await root.stopProfile();
    const sources = Object.fromEntries(Object.entries(end).map(([key, value]) => [key, value - (begin.counters[key] ?? 0)]));
    fs.writeFileSync(process.env.BENCH_OUT, JSON.stringify({ profile, sources, elapsedMs: Date.now() - begin.at, sourceFps: options.sourceFps ?? null, runtime: runtime() }));
    root.setTitle("bench:done");
  };
  root = pixel.createRoot({
    onKey(event) {
      if (event.kind !== "press") return;
      if (event.key === "f9") {
        void go();
        return true;
      }
      if (event.key === "f10") {
        void stop();
        return true;
      }
      if (event.mods.ctrl && event.key === "c") {
        root.stop();
        return true;
      }
      return options.onKey ? options.onKey(event) : false;
    },
  });
  title = (text) => root.setTitle(text);
  root.render(h(App, { ready: () => root.setTitle("bench:ready") }));
  return root;
}

function cacheFile(name, make) {
  const dir = path.join(__dirname, "../out/assets");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    const temp = `${file}.${process.pid}`;
    fs.writeFileSync(temp, make());
    fs.renameSync(temp, file);
  }
  return file;
}

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, "ascii"), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

function png(width, height, color) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(color(x, y), y * stride + 1 + x * 3);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

function gifFrame(width, height, pixels, delay) {
  const codes = [];
  let run = 0;
  for (const value of pixels) {
    if (run === 0) codes.push(256);
    codes.push(value);
    run = (run + 1) % 254;
  }
  codes.push(257);
  const bytes = [];
  let held = 0;
  let bits = 0;
  for (const code of codes) {
    held |= code << bits;
    bits += 9;
    while (bits >= 8) {
      bytes.push(held & 0xff);
      held >>>= 8;
      bits -= 8;
    }
  }
  if (bits > 0) bytes.push(held & 0xff);
  const blocks = [];
  for (let at = 0; at < bytes.length; at += 255) {
    const part = bytes.slice(at, at + 255);
    blocks.push(part.length, ...part);
  }
  return [0x21, 0xf9, 4, 0, delay & 0xff, delay >> 8, 0, 0, 0x2c, 0, 0, 0, 0, width & 0xff, width >> 8, height & 0xff, height >> 8, 0, 8, ...blocks, 0];
}

function gif(width, height, frames, delay) {
  const palette = [];
  for (let i = 0; i < 256; i++) palette.push((i * 37) & 0xff, (i * 91) & 0xff, (i * 173) & 0xff);
  const out = [...Buffer.from("GIF89a"), width & 0xff, width >> 8, height & 0xff, height >> 8, 0xf7, 0, 0, ...palette, 0x21, 0xff, 11, ...Buffer.from("NETSCAPE2.0"), 3, 1, 0, 0, 0];
  for (let frame = 0; frame < frames; frame++) {
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels[y * width + x] = (x + y + frame * 16) & 0xff;
    out.push(...gifFrame(width, height, pixels, delay));
  }
  out.push(0x3b);
  return Buffer.from(out);
}

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

module.exports = { pixel, React, h, start, scrolled, cacheFile, png, gif, random };
