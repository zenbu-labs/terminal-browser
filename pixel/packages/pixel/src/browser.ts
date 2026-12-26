import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { apparmorSetup, linuxSandboxError } from "./sandbox";
import { missingLibraries, packagesFor } from "./browser-dependencies";
import { appExecutable } from "./app-executable";

export type BrowserSupport =
  | { available: true; executable: string }
  | { available: false; reason: "missing" | "libraries" | "loader" | "sandbox"; libraries: string[]; packages?: string[]; message: string; command?: string; needsAppArmor?: boolean };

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

function osRelease() {
  try {
    return fs.readFileSync("/etc/os-release", "utf8");
  } catch {
    return "";
  }
}

export function libraryInstallCommand(libraries: string[], release = osRelease()): string | undefined {
  return aptCommand(packagesFor(libraries, release));
}

function aptCommand(packages: string[] | undefined) {
  if (packages) return "sudo apt-get update && sudo apt-get install " + packages.join(" ");
}

export function installBrowserLibraries(executable?: string): BrowserSupport {
  const support = browserSupport({ executable });
  if (support.available || support.reason !== "libraries") return support;
  const packages = support.packages;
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
  if (linuxSandboxError(support.executable)?.needsAppArmor) apparmorSetup(support.executable);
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
    const libraries = missingLibraries(output);
    if (libraries.length) {
      const packages = packagesFor(libraries, osRelease());
      const command = aptCommand(packages);
      // fixme: placeholder copy
      const message = "Browser support needs " + libraries.join(", ") + (command ? ". Run " + command : ". Install these libraries with your package manager.");
      return { available: false, reason: "libraries", libraries, packages, message, command };
    }
    if ((result.status !== 0 && !isLauncherScript(binary)) || /version .* not found/.test(output)) {
      // fixme: placeholder copy
      return { available: false, reason: "loader", libraries: [], message: "Could not load the browser. " + (result.error?.message ?? output.trim()) };
    }
    if (options.sandbox ?? process.env.PIXEL_BROWSER_SANDBOX === "1") {
      const error = linuxSandboxError(binary);
      if (error) return { available: false, reason: "sandbox", libraries: [], ...error };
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
