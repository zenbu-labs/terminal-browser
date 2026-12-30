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
  for (const file of [ICON, BRAND_SCRIPT]) hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

export function devAppExecutable(electronApp: string): string {
  const stamp = fingerprint(electronApp).slice(0, 16);
  const app = path.join(DEV_DIR, stamp, "terminal-browser.app");
  const executable = path.join(app, "Contents", "MacOS", "terminal-browser");
  if (fs.existsSync(executable)) return executable;
  process.stderr.write("terminal-browser: preparing the dev app bundle\n");
  const staging = path.join(DEV_DIR, `staging-${process.pid}`, "terminal-browser.app");
  try {
    fs.mkdirSync(path.dirname(app), { recursive: true });
    execFileSync("bash", [BRAND_SCRIPT, electronApp, staging, DEV_BUNDLE_ID], { stdio: ["ignore", "ignore", "inherit"] });
    execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", staging], { stdio: ["ignore", "ignore", "inherit"] });
    try {
      fs.renameSync(staging, app);
    } catch (error) {
      if (!fs.existsSync(executable)) throw error;
    }
  } finally {
    fs.rmSync(path.dirname(staging), { recursive: true, force: true });
  }
  for (const entry of fs.readdirSync(DEV_DIR)) {
    if (entry !== stamp && !entry.startsWith("staging-")) fs.rmSync(path.join(DEV_DIR, entry), { recursive: true, force: true });
  }
  return executable;
}
