import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { apparmorSetup, linuxSandboxError } from "./sandbox";
import { missingLibraries, packagesFor } from "./browser-dependencies";
import { appExecutable } from "./app-executable";

const ENGINE = path.resolve(__dirname, "../electron/dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/pixel" : "pixel");

export type WebViewSupport =
  | { available: true; executable: string }
  | { available: false; reason: "missing" | "libraries" | "loader" | "sandbox"; libraries: string[]; packages?: string[]; message: string; command?: string; needsAppArmor?: boolean };

export function browserSandbox(): boolean {
  return process.env.PIXEL_BROWSER_SANDBOX !== "0";
}

export function runsAsRoot(): boolean {
  return process.getuid?.() === 0;
}

function osRelease() {
  try {
    return fs.readFileSync("/etc/os-release", "utf8");
  } catch {
    return "";
  }
}

export function installSystemLibraries(executable?: string): WebViewSupport {
  const support = checkMachineWebViewSupport({ executable, sandbox: false });
  if (support.available || !support.packages) return support;
  for (const args of [["update"], ["install", ...support.packages]]) {
    const [command, ...rest] = [...(runsAsRoot() ? [] : ["sudo"]), "apt-get", ...args];
    const result = spawnSync(command, rest, { stdio: "inherit" });
    if (result.error) throw result.error;
    // fixme: placeholder copy
    if (result.status !== 0) throw new Error("Could not install the system libraries.");
  }
  return checkMachineWebViewSupport({ executable, sandbox: false });
}

export function installAppArmorProfile(executable?: string): WebViewSupport {
  const support = checkMachineWebViewSupport({ executable, sandbox: false });
  if (!support.available || process.platform !== "linux") return support;
  if (linuxSandboxError(support.executable)?.needsAppArmor) apparmorSetup(support.executable);
  return checkMachineWebViewSupport({ executable: support.executable, sandbox: true });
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

export function checkMachineWebViewSupport(options: { executable?: string; sandbox?: boolean } = {}): WebViewSupport {
  const chosen = options.executable || process.env.PIXEL_ELECTRON_APP;
  let binary = chosen || ENGINE;
  try {
    binary = appExecutable(binary);
    fs.accessSync(binary, fs.constants.X_OK);
  } catch {
    // fixme: placeholder copy
    const message = chosen ? `There is no browser engine at ${chosen}` : "The browser engine is missing.\nRun the app with pixel dev to download it, or add it when you bundle the app.";
    return { available: false, reason: "missing", libraries: [], message };
  }
  if (process.platform === "linux") {
    const result = spawnSync("ldd", [binary], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 5000 });
    const output = [result.stdout, result.stderr].join("\n");
    const libraries = missingLibraries(output);
    if (libraries.length) {
      const packages = packagesFor(libraries, osRelease());
      const aptGet = runsAsRoot() ? "apt-get" : "sudo apt-get";
      const command = packages && `${aptGet} update && ${aptGet} install ${packages.join(" ")}`;
      // fixme: placeholder copy
      const message = `WebViews require the following system libraries to be installed:\n  ${(packages ?? libraries).join(", ")}\n\n${command ? `To install them, run:\n  ${command}` : "Install them with your package manager."}`;
      return { available: false, reason: "libraries", libraries, packages, message, command };
    }
    if ((result.status !== 0 && !isLauncherScript(binary)) || /version .* not found/.test(output)) {
      // fixme: placeholder copy
      return { available: false, reason: "loader", libraries: [], message: "Could not load the browser engine. " + (result.error?.message ?? output.trim()) };
    }
    if (options.sandbox ?? browserSandbox()) {
      const error = linuxSandboxError(binary);
      if (error) return { available: false, reason: "sandbox", libraries: [], ...error };
    }
  }
  return { available: true, executable: binary };
}
