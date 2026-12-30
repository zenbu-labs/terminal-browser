import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve(__dirname, "..", "..");
const BRAND_SCRIPT = path.join(REPO, "scripts", "brand-app.sh");
const ICON = path.join(REPO, "assets", "app-icon", "terminal-browser.icns");
const DEV_BUNDLE_ID = "dev.zenbu.terminal-browser.dev";
const DEV_DIR = path.join(REPO, "browser", ".electron");

function fingerprint(electronApp: string): string {
  const hash = crypto.createHash("sha256");
  const framework = path.join(electronApp, "Contents", "Frameworks", "Electron Framework.framework", "Electron Framework");
  for (const file of [path.join(electronApp, "Contents", "MacOS", "pixel"), path.join(electronApp, "Contents", "Info.plist"), framework]) {
    const stat = fs.statSync(file);
    hash.update(`${file}:${stat.size}:${stat.mtimeMs}\n`);
  }
  for (const file of [ICON, BRAND_SCRIPT, __filename]) hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

const FUSE_SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const FUSE_FILE_PRIVILEGES = 7;

function turnOffFilePrivileges(binary: string): void {
  const bytes = fs.readFileSync(binary);
  const sentinel = bytes.indexOf(FUSE_SENTINEL);
  if (sentinel < 0) throw new Error(`no electron fuses in ${binary}`);
  const fuse = sentinel + FUSE_SENTINEL.length + 2 + FUSE_FILE_PRIVILEGES;
  const file = fs.openSync(binary, "r+");
  try {
    fs.writeSync(file, "0", fuse);
  } finally {
    fs.closeSync(file);
  }
}

function sign(target: string): void {
  execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", target], { stdio: ["ignore", "ignore", "inherit"] });
}

export function devElectron(electronDist: string): string {
  return process.platform === "darwin" ? devAppExecutable(path.join(electronDist, "Electron.app")) : devLinuxExecutable(electronDist);
}

function removeOtherBuilds(stamp: string): void {
  for (const entry of fs.readdirSync(DEV_DIR)) {
    if (entry !== stamp && !entry.startsWith("staging-")) fs.rmSync(path.join(DEV_DIR, entry), { recursive: true, force: true });
  }
}

function devLinuxExecutable(electronDist: string): string {
  const original = path.join(electronDist, "pixel");
  const { size, mtimeMs } = fs.statSync(original);
  const stamp = crypto.createHash("sha256").update(`${original}:${size}:${mtimeMs}`).digest("hex").slice(0, 16);
  const executable = path.join(DEV_DIR, stamp, "pixel");
  if (fs.existsSync(executable)) return executable;
  const staging = path.join(DEV_DIR, `staging-${process.pid}`);
  try {
    fs.mkdirSync(staging, { recursive: true });
    execFileSync("cp", ["-a", `${electronDist}/.`, staging]);
    turnOffFilePrivileges(path.join(staging, "pixel"));
    try {
      fs.renameSync(staging, path.dirname(executable));
    } catch (error) {
      if (!fs.existsSync(executable)) throw error;
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  removeOtherBuilds(stamp);
  return executable;
}

function devAppExecutable(electronApp: string): string {
  const stamp = fingerprint(electronApp).slice(0, 16);
  const app = path.join(DEV_DIR, stamp, "terminal-browser.app");
  const executable = path.join(app, "Contents", "MacOS", "terminal-browser");
  if (fs.existsSync(executable)) return executable;
  process.stderr.write("terminal-browser: preparing the dev app bundle\n");
  const staging = path.join(DEV_DIR, `staging-${process.pid}`, "terminal-browser.app");
  try {
    fs.mkdirSync(path.dirname(app), { recursive: true });
    execFileSync("bash", [BRAND_SCRIPT, electronApp, staging, DEV_BUNDLE_ID], { stdio: ["ignore", "ignore", "inherit"] });
    const framework = path.join(staging, "Contents", "Frameworks", "Electron Framework.framework");
    turnOffFilePrivileges(path.join(framework, "Electron Framework"));
    sign(framework);
    sign(staging);
    try {
      fs.renameSync(staging, app);
    } catch (error) {
      if (!fs.existsSync(executable)) throw error;
    }
  } finally {
    fs.rmSync(path.dirname(staging), { recursive: true, force: true });
  }
  removeOtherBuilds(stamp);
  return executable;
}
