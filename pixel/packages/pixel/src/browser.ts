import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { apparmorSetup, linuxSandboxError } from "./sandbox";
import { appExecutable } from "./app-executable";

export type BrowserSupport =
  | { available: true; executable: string }
  | { available: false; reason: "missing" | "libraries" | "loader" | "sandbox"; libraries: string[]; message: string; command?: string };

export function browserDirectory(): string {
  const version = require("../package.json").config.electron;
  const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(cache, "pixel", "browser", version, process.platform + "-" + process.arch);
}

function executable(): string {
  if (process.env.PIXEL_ELECTRON_APP) return appExecutable(process.env.PIXEL_ELECTRON_APP);
  const binary = process.platform === "darwin" ? "Electron.app/Contents/MacOS/pixel" : "pixel";
  const local = path.resolve(__dirname, "../electron/dist", binary);
  return fs.existsSync(local) ? local : path.join(browserDirectory(), binary);
}

function packagesFor(libraries: string[], release: string): string[] | undefined {
  const distro = /^ID=["']?([\w-]+)/m.exec(release)?.[1];
  const version = Number(/^VERSION_ID=["']?(\d+(?:\.\d+)?)/m.exec(release)?.[1]);
  if ((distro !== "ubuntu" && distro !== "debian") || !Number.isFinite(version)) return;
  const t64 = version >= (distro === "ubuntu" ? 24.04 : 13) ? "t64" : "";
  const packages: Record<string, string> = {
    "libnspr4.so": "libnspr4", "libplds4.so": "libnspr4", "libplc4.so": "libnspr4",
    "libnss3.so": "libnss3", "libnssutil3.so": "libnss3", "libsmime3.so": "libnss3", "libssl3.so": "libnss3",
    "libasound.so.2": "libasound2" + t64, "libgtk-3.so.0": "libgtk-3-0" + t64,
    "libatk-1.0.so.0": "libatk1.0-0" + t64, "libatk-bridge-2.0.so.0": "libatk-bridge2.0-0" + t64,
    "libatspi.so.0": "libatspi2.0-0" + t64, "libcups.so.2": "libcups2" + t64,
    "libglib-2.0.so.0": "libglib2.0-0" + t64, "libgobject-2.0.so.0": "libglib2.0-0" + t64,
    "libgio-2.0.so.0": "libglib2.0-0" + t64, "libdbus-1.so.3": "libdbus-1-3",
    "libgbm.so.1": "libgbm1", "libdrm.so.2": "libdrm2", "libX11.so.6": "libx11-6",
    "libXcomposite.so.1": "libxcomposite1", "libXdamage.so.1": "libxdamage1", "libXext.so.6": "libxext6",
    "libXfixes.so.3": "libxfixes3", "libXrandr.so.2": "libxrandr2", "libxcb.so.1": "libxcb1",
    "libxkbcommon.so.0": "libxkbcommon0", "libpango-1.0.so.0": "libpango-1.0-0", "libcairo.so.2": "libcairo2",
  };
  if (!libraries.length || libraries.some(lib => !Object.hasOwn(packages, lib))) return;
  return [...new Set(libraries.map(lib => packages[lib]))];
}

function osRelease() {
  try {
    return fs.readFileSync("/etc/os-release", "utf8");
  } catch {
    return "";
  }
}

export function libraryInstallCommand(libraries: string[], release = osRelease()): string | undefined {
  const packages = packagesFor(libraries, release);
  if (packages) return "sudo apt-get update && sudo apt-get install " + packages.join(" ");
}

export function installBrowserLibraries(executable?: string): BrowserSupport {
  const support = browserSupport({ executable });
  if (support.available || support.reason !== "libraries") return support;
  const packages = packagesFor(support.libraries, osRelease());
  if (!packages) return support;
  for (const args of [["update"], ["install", ...packages]]) {
    const result = spawnSync("sudo", ["apt-get", ...args], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error("Browser library installation failed");
  }
  return browserSupport({ executable });
}

export function installBrowserSandbox(executable?: string): BrowserSupport {
  const support = browserSupport({ executable, sandbox: false });
  if (!support.available || process.platform !== "linux") return support;
  if (linuxSandboxError(support.executable)) apparmorSetup(support.executable);
  return browserSupport({ executable: support.executable, sandbox: true });
}

function isLauncherScript(binary: string): boolean {
  const fd = fs.openSync(binary, "r");
  try {
    const magic = Buffer.alloc(2);
    return fs.readSync(fd, magic) === 2 && magic.toString() === "#!";
  } finally {
    fs.closeSync(fd);
  }
}

export function browserSupport(options: { executable?: string; installCommand?: string; sandbox?: boolean } = {}): BrowserSupport {
  let binary = options.executable;
  try {
    binary ??= executable();
    fs.accessSync(binary, fs.constants.X_OK);
  } catch {
    const command = options.installCommand;
    // fixme: placeholder copy
    const message = command ? "Install browser support with " + command : "Browser support is not installed.";
    return { available: false, reason: "missing", libraries: [], message, command };
  }
  if (process.platform === "linux") {
    const result = spawnSync("ldd", [binary], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 5000 });
    const output = [result.stdout, result.stderr].join("\n");
    const libraries = [...new Set(Array.from(output.matchAll(/^\s*(\S+) => not found/gm), m => m[1]))];
    if (libraries.length) {
      const command = libraryInstallCommand(libraries);
      // fixme: placeholder copy
      const message = "Browser support needs " + libraries.join(", ") + (command ? ". Run " + command : ". Install these libraries with your package manager.");
      return { available: false, reason: "libraries", libraries, message, command };
    }
    if ((result.status !== 0 && !isLauncherScript(binary)) || /version .* not found/.test(output)) {
      // fixme: placeholder copy
      return { available: false, reason: "loader", libraries: [], message: "Could not load the browser. " + (result.error?.message ?? output.trim()) };
    }
    if (options.sandbox ?? process.env.PIXEL_BROWSER_SANDBOX === "1") {
      const message = linuxSandboxError(binary);
      if (message) return { available: false, reason: "sandbox", libraries: [], message };
    }
  }
  return { available: true, executable: binary };
}

export function installBrowser(): BrowserSupport {
  const support = browserSupport();
  if (support.available || support.reason !== "missing") return support;
  const script = path.resolve(__dirname, "../scripts/postinstall.mjs");
  if (spawnSync("unzip", ["-v"], { stdio: "ignore" }).error) {
    // fixme: placeholder copy
    throw new Error("Install unzip with your package manager, then run browser setup again.");
  }
  const result = spawnSync(process.execPath, [script, "--browser"], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Browser installation failed");
  return browserSupport();
}
