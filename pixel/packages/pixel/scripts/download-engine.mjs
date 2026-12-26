import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const packageDir = path.resolve(import.meta.dirname, "..");
const version = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8")).config.electron;
const electronDir = path.join(packageDir, "electron");
const dest = path.join(electronDir, "dist");
const typesFile = path.join(electronDir, "electron.d.ts");
const typesMarker = path.join(electronDir, ".electron.d.ts.source");
const marker = path.join(dest, ".zenbu-electron-sha256");
const engineOnly = process.argv[2] !== undefined;
const skipBinary = !engineOnly && process.env.PIXEL_SKIP_DOWNLOAD === "1";

const platforms = {
  "darwin-arm64": "darwin-arm64",
  "darwin-x64": "darwin-x64",
  "linux-x64": "linux-x64",
  "linux-arm64": "linux-arm64",
};
const target = process.argv[2] ?? `${process.platform}-${process.arch}`;
const platform = platforms[target];
if (!platform) {
  process.stderr.write(`pixel: unsupported platform ${target}\n`);
  process.exit(1);
}

// Patched electron builds are published as electron-v<version> releases. Newer ones live on
// the terminal-browser repo, where pixel now lives; older ones stayed on the archived pixel repo.
const mirrors = process.env.PIXEL_ELECTRON_MIRROR
  ? [process.env.PIXEL_ELECTRON_MIRROR]
  : [
      `https://github.com/zenbu-labs/terminal-browser/releases/download/electron-v${version}`,
      `https://github.com/zenbu-labs/pixel/releases/download/electron-v${version}`,
    ];
let mirror = mirrors[0];
const zipName = `electron-v${version}-${platform}.zip`;

async function fetchBytes(url) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function reason(error) {
  return error.cause?.message || error.cause?.code || error.message;
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function isSymlink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

function readMarker(file) {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
}

fs.mkdirSync(path.dirname(dest), { recursive: true });

let shasums;
let lastError;
for (const candidate of mirrors) {
  try {
    shasums = (await fetchBytes(`${candidate}/SHASUMS256.txt`)).toString("utf8");
    mirror = candidate;
    break;
  } catch (error) {
    lastError = error;
  }
}
if (!shasums) {
  const error = lastError;
  if (skipBinary && fs.existsSync(typesFile)) process.exit(0);
  // fixme: placeholder copy
  process.stderr.write(`Could not download the browser engine: ${reason(error)}\n`);
  process.exit(1);
}
const listed = (name) =>
  shasums
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find((columns) => columns[1] === `*${name}` || columns[1] === name)?.[0];

// Types: generated from the patched docs by the same build as the binary. Older
// releases predate that asset, so fall back to upstream's types for the version.
const typesSha = listed("electron.d.ts");
const wantedSource = typesSha ? `${version} ${typesSha}` : `${version} npm`;
if (!engineOnly && (readMarker(typesMarker) !== wantedSource || !fs.existsSync(typesFile))) {
  let bytes;
  if (typesSha) {
    bytes = await fetchBytes(`${mirror}/electron.d.ts`);
    if (sha256(bytes) !== typesSha) {
      process.stderr.write(`pixel: electron.d.ts does not match SHASUMS256.txt\n`);
      process.exit(1);
    }
  } else {
    const tgz = await fetchBytes(`https://registry.npmjs.org/electron/-/electron-${version}.tgz`);
    bytes = execFileSync("tar", ["-xzf", "-", "-O", "package/electron.d.ts"], {
      input: tgz,
      maxBuffer: 64 * 1024 * 1024,
    });
  }
  fs.writeFileSync(typesFile, bytes);
  fs.writeFileSync(typesMarker, wantedSource);
  process.stderr.write(`pixel: installed electron.d.ts for v${version}\n`);
}

if (skipBinary) process.exit(0);

const expected = listed(zipName);
if (!expected) {
  process.stderr.write(`pixel: ${zipName} is missing from ${mirror}/SHASUMS256.txt\n`);
  process.exit(1);
}
const frameworkBinary = path.join(
  dest, "Electron.app", "Contents", "Frameworks", "Electron Framework.framework", "Electron Framework",
);
const installed = () => readMarker(marker) === expected && (!target.startsWith("darwin") || isSymlink(frameworkBinary));
if (installed()) process.exit(0);

// Package managers that copy this package (pnpm file: links, fresh installs)
// run this script again, so downloaded zips are kept per user and reused.
const cacheDir = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "pixel");
const tmp = fs.mkdtempSync(path.join(path.dirname(dest), ".pixel-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(1));
try {
  const cached = path.join(cacheDir, zipName);
  let bytes = fs.existsSync(cached) ? fs.readFileSync(cached) : null;
  if (!bytes || sha256(bytes) !== expected) {
    // fixme: placeholder copy
    process.stdout.write("Downloading browser engine...\n");
    bytes = await fetchBytes(`${mirror}/${zipName}`);
    const actual = sha256(bytes);
    if (actual !== expected) {
      throw new Error(`${zipName} does not match SHASUMS256.txt (expected ${expected}, got ${actual})`);
    }
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cached, bytes);
  }
  const zip = path.join(tmp, zipName);
  fs.writeFileSync(zip, bytes);
  const unpacked = path.join(tmp, "app");
  fs.mkdirSync(unpacked);
  try {
    execFileSync("unzip", ["-q", zip, "-d", unpacked], { stdio: "inherit" });
  } catch (error) {
    // fixme: placeholder copy
    if (error.code === "ENOENT") throw new Error("unzip is not installed. Install it with your package manager, then try again.");
    throw error;
  }
  const stamped = fs.readFileSync(path.join(unpacked, "version"), "utf8").trim();
  if (stamped !== version) {
    throw new Error(`fetched electron stamps itself ${stamped}, expected ${version}`);
  }
  fs.writeFileSync(path.join(unpacked, path.basename(marker)), expected);
  if (!installed()) {
    if (fs.existsSync(dest)) fs.renameSync(dest, path.join(tmp, "previous"));
    fs.renameSync(unpacked, dest);
  }
} catch (error) {
  // fixme: placeholder copy
  process.stderr.write(`Could not download the browser engine: ${reason(error)}\n`);
  process.exit(1);
}
