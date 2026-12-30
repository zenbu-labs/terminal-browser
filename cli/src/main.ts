#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";

import {
  DAEMON_SOCKET,
  DAEMON_START_LOCK,
  ensureSocketsDir,
  LOGS_DIR,
  ensureDataDir,
  LAUNCH_ENV,
  launcherPath,
  socketTerminal,
  terminalSocket,
  splitLineAnchor,
} from "shared";
import {
  callerTty,
  canSplit,
  cannotOpenPanes,
  checkTerminal,
  detect,
} from "@zenbu-labs/pixel/terminal";
import type { Direction, Terminal, TerminalCheck } from "@zenbu-labs/pixel/terminal";
import { actionCommand } from "./action";
import { extensionsCommand } from "./extensions";
import { askToAllowPassthrough, passthroughHint } from "./passthrough";
import { control } from "./control";
import { handScreenOver, holdScreen, keepHeldScreen, releaseScreen } from "./hold-screen";
import { devAppExecutable } from "./dev-app";
import { checkBrowser, ensureSetup, setupCommand } from "./setup";
import { commandHelp, helpTopics, rootHelp } from "./help";
import { browsers, describe, recordKey } from "./instances";
import type { Browser } from "./instances";
import { lsCommand } from "./ls";
import { instances } from "./registry";
import { apparmorSetup, deniedRefusal, linuxSandboxError, sandboxRefusal } from "./sandbox";
import { appExecutable } from "@zenbu-labs/pixel/app-executable";
import { connectSsh, stopSshTunnel, validateSshTarget } from "@zenbu-labs/pixel/ssh";
import type { SshSession, SshTunnelRef } from "@zenbu-labs/pixel/ssh";
import type { InstanceRecord } from "./registry";
import { installedVersion, upgradeCommand } from "./upgrade";
import { claudeBridgeCommand } from "./claude-bridge";
import { configCommand } from "./config";

const DIST_ROOT = process.env.TERMINAL_BROWSER_DIST_ROOT ?? null;
const PASSED_TO_DAEMON = new Set(["PIXEL_KITTY_LOG", "PIXEL_SCREEN_SOCKET", "PIXEL_REX_IMAGE_SCALE", "PIXEL_TILE_PX", "PIXEL_KEEP_SCREENS", "PIXEL_WEB_STRIPE_PX", "PIXEL_SILENT_SPEECH"]);
const CAPABILITIES = ["embedding", "image-frames"] as const;
delete process.env.ELECTRON_RUN_AS_NODE;

const RELOADED_ENV = "TERMINAL_BROWSER_RELOADED";

interface KeptTunnel extends SshTunnelRef {
  socksPort: number;
}

interface Reloaded {
  tunnel: KeptTunnel | null;
}

function takeReloaded(): Reloaded | null {
  const text = process.env[RELOADED_ENV];
  delete process.env[RELOADED_ENV];
  return text ? (JSON.parse(text) as Reloaded) : null;
}

const reloaded = takeReloaded();
let openTunnel: KeptTunnel | null = null;
if (reloaded) keepHeldScreen();

function fail(message: string): never {
  releaseScreen();
  process.stderr.write(`terminal-browser: ${message}\n`);
  process.exit(1);
}

function reportOpened(browser: string, tab?: number | string | null) {
  const where = tab === undefined || tab === null ? browser : `tab ${tab} in ${browser}`;
  process.stdout.write(`opened ${where} (terminal-browser ls for details)\n`);
}

function takeFlag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value === undefined) fail(`${name} requires a value`);
  args.splice(at, 2);
  return value;
}

function takeBoolFlag(args: string[], name: string): boolean {
  const at = args.indexOf(name);
  if (at < 0) return false;
  args.splice(at, 1);
  return true;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ELECTRON_DIST_BIN =
  process.platform === "darwin"
    ? ["terminal-browser.app", "Contents", "MacOS", "terminal-browser"]
    : ["pixel"];

function browserDirectory(): string {
  return path.resolve(__dirname, "..", "..", "browser");
}

function electronBinary(): string {
  const override = process.env.PIXEL_ELECTRON_APP;
  if (override) return appExecutable(override);
  if (DIST_ROOT) return path.join(DIST_ROOT, "electron", ...ELECTRON_DIST_BIN);
  const library = require.resolve("@zenbu-labs/pixel/package.json", { paths: [browserDirectory()] });
  const electronDist = path.join(path.dirname(library), "electron", "dist");
  if (process.platform === "darwin") return devAppExecutable(path.join(electronDist, "Electron.app"));
  return path.join(electronDist, "pixel");
}

// Without a display Chromium finds no mouse and no GPU, so pages would get their touch layout and
// no WebGL. The pointer values are the ones Playwright uses for its headless browsers.
const DESKTOP_WITHOUT_DISPLAY = [
  "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
  "--enable-unsafe-swiftshader",
];

// Chromium turns the C locale, the default in containers, into a language called "c" that sites see.
function lacksLocale(): boolean {
  if (process.platform !== "linux") return false;
  const { LANGUAGE, LC_ALL, LC_MESSAGES, LANG } = process.env;
  return /^(C|POSIX)?(\.|$)/.test(LANGUAGE || LC_ALL || LC_MESSAGES || LANG || "");
}

function browserLaunchCommand(argv: string[]): { command: string[]; cwd: string; log: string } {
  const browserDir = browserDirectory();
  let electron: string;
  try {
    electron = electronBinary();
    checkBrowser(electron);
  } catch (error) {
    fail((error as Error).message);
  }
  const main = path.join(browserDir, "dist", "main.js");
  if (!fs.existsSync(main)) fail(`missing ${main} — build the browser first (pnpm --filter terminal-browser build)`);
  if (process.platform === "linux") {
    let sandboxError = linuxSandboxError(electron);
    if (sandboxError) {
      apparmorSetup(electron);
      sandboxError = linuxSandboxError(electron);
    }
    if (sandboxError) fail(sandboxError);
  }
  // headless ozone reports a 1x1 screen unless told otherwise:
  // https://source.chromium.org/chromium/chromium/src/+/refs/tags/150.0.7871.212:ui/ozone/platform/headless/headless_screen.cc;l=37-46
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    argv = [...argv, "--ozone-platform=headless", "--screen-info={8192x8192}", ...DESKTOP_WITHOUT_DISPLAY];
  }
  ensureDataDir();
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const log = path.join(LOGS_DIR, "stderr.log");
  const quoted = [electron, main, ...argv]
    .map((arg) => `'${arg.replaceAll("'", `'\\''`)}'`)
    .join(" ");
  const language = lacksLocale() ? "export LANGUAGE=en_US; " : "";
  const line = `${language}exec ${quoted} 2>>'${log.replaceAll("'", `'\\''`)}'`;
  return { command: ["/bin/sh", "-c", line], cwd: browserDir, log };
}

function clientLaunchCommand(command: "open" | "attach", argv: string[]): string[] {
  const launcher = launcherPath() ?? (DIST_ROOT ? path.join(DIST_ROOT, "bin", "terminal-browser") : null);
  const runner = launcher ? [launcher] : [process.execPath, path.resolve(__dirname, "main.js")];
  return [...runner, command, ...argv];
}

function ownTtyPath(): string | null {
  try {
    const out = execFileSync("tty", {
      stdio: ["inherit", "pipe", "ignore"],
      encoding: "utf8",
    }).trim();
    return out.startsWith("/dev/") ? out : null;
  } catch {
    return null;
  }
}

function interactiveTty(): string | null {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  return ownTtyPath();
}

function browserBuildStamp(): string {
  const main = path.resolve(__dirname, "..", "..", "browser", "dist", "main.js");
  try {
    const overrides = [...PASSED_TO_DAEMON].filter((key) => process.env[key] !== undefined).sort().map((key) => `${key}=${process.env[key]}`);
    return [Math.floor(fs.statSync(main).mtimeMs), fs.realpathSync(electronBinary()), ...overrides].join(" ");
  } catch {
    return "unknown";
  }
}

function connectDaemon(): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    ensureSocketsDir();
    const socket = net.connect(DAEMON_SOCKET);
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

const DAEMON_START_LIMIT_MS = 120_000;
const DAEMON_STOP_LIMIT_MS = 5_000;
const RELOAD_STOP_LIMIT_MS = 10_000;
const SQLITE_BUSY = 5;

interface StartingDaemon {
  child: ChildProcess;
  log: string;
  logStart: number;
  exit: string | null;
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function spawnDaemon(): StartingDaemon {
  const { command, cwd, log } = browserLaunchCommand(["--daemon"]);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("PIXEL_") || PASSED_TO_DAEMON.has(key) || key.startsWith("PIXEL_VERIFY_DAMAGE")),
  );
  env.NODE_ENV ??= "production";
  delete env.OSC7577_TOKEN;
  const logStart = fileSize(log);
  const child = spawn(command[0], command.slice(1), { cwd, detached: true, stdio: "ignore", env });
  child.unref();
  const daemon: StartingDaemon = { child, log, logStart, exit: null };
  child.once("error", (error) => {
    // fixme: placeholder copy
    daemon.exit = `could not be started (${error.message})`;
  });
  child.once("exit", (code, signal) => {
    // fixme: placeholder copy
    daemon.exit = signal ? `was killed by ${signal}` : `exited with code ${code}`;
  });
  return daemon;
}

function logSince(log: string, start: number): string {
  try {
    const written = fs.readFileSync(log).subarray(start).toString("utf8").trim();
    return written.split("\n").slice(-20).join("\n");
  } catch {
    return "";
  }
}

function startFailure(daemon: StartingDaemon, why: string): Error {
  const output = logSince(daemon.log, daemon.logStart);
  const indented = output.replace(/^/gm, "  ");
  // fixme: placeholder copy
  const detail = output ? `, and it wrote:\n\n${indented}\n\n` : ". ";
  // fixme: placeholder copy
  return new Error(`the browser daemon ${why}${detail}Its log is ${daemon.log}`);
}

function takeStartLock(lock: DatabaseSync): boolean {
  try {
    lock.exec("BEGIN IMMEDIATE");
    return true;
  } catch (error) {
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return false;
    throw error;
  }
}

async function daemonSocket(): Promise<net.Socket> {
  ensureSocketsDir();
  try {
    return await connectDaemon();
  } catch {}
  const lock = new DatabaseSync(DAEMON_START_LOCK);
  try {
    return await startDaemon(lock);
  } finally {
    lock.close();
  }
}

async function startDaemon(lock: DatabaseSync): Promise<net.Socket> {
  const deadline = Date.now() + DAEMON_START_LIMIT_MS;
  while (!takeStartLock(lock)) {
    await sleep(50);
    try {
      return await connectDaemon();
    } catch {}
    // fixme: placeholder copy
    if (Date.now() > deadline) throw new Error(`another terminal-browser was still starting the browser daemon after ${DAEMON_START_LIMIT_MS / 1000}s`);
  }
  try {
    return await connectDaemon();
  } catch {}
  const daemon = spawnDaemon();
  for (;;) {
    try {
      return await connectDaemon();
    } catch {}
    if (daemon.exit) {
      try {
        return await connectDaemon();
      } catch {}
      // fixme: placeholder copy
      throw startFailure(daemon, `${daemon.exit} before it was ready`);
    }
    if (Date.now() > deadline) {
      daemon.child.kill("SIGKILL");
      // fixme: placeholder copy
      throw startFailure(daemon, `was still not ready after ${DAEMON_START_LIMIT_MS / 1000}s, so it was stopped`);
    }
    await sleep(50);
  }
}

interface DaemonReply {
  ok?: boolean;
  error?: string;
  session?: string;
  event?: string;
  code?: number;
  sessions?: number;
  pid?: number;
  args?: string[];
  version?: string | null;
}

function nextReply(socket: net.Socket, onLine: (reply: DaemonReply) => void): void {
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      try {
        onLine(JSON.parse(line) as DaemonReply);
      } catch {}
    }
  });
}


interface HeadlessOptions {
  viewport: { width: number; height: number };
  tunnel: SshTunnelRef | null;
}

async function openSession(
  argv: string[],
  tty: string | null,
  headless?: HeadlessOptions,
): Promise<{ socket: net.Socket; reply: DaemonReply }> {
  const payload = {
    cmd: "open",
    tty,
    headless,
    argv,
    env: process.env,
    cwd: process.cwd(),
    launcher: headless ? undefined : { pid: process.pid, command: clientLaunchCommand("open", []), cwd: process.cwd() },
  };
  const ask = (socket: net.Socket, build: string | null) =>
    new Promise<DaemonReply>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("daemon open timed out")), 20_000);
      nextReply(socket, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      socket.once("close", () => {
        clearTimeout(timer);
        reject(new Error("daemon closed the connection"));
      });
      socket.write(`${JSON.stringify(build ? { ...payload, build } : payload)}\n`);
    });
  let socket = await daemonSocket();
  let reply = await ask(socket, browserBuildStamp());
  if (reply.ok === false && reply.error === "stale") {
    socket.destroy();
    await sleep(700);
    socket = await daemonSocket();
    reply = await ask(socket, browserBuildStamp());
  }
  if (reply.ok === false && reply.error === "stale") {
    socket.destroy();
    socket = await daemonSocket();
    reply = await ask(socket, null);
  }
  return { socket, reply };
}

async function daemonPid(): Promise<number | null> {
  for (const record of await instances()) {
    try {
      process.kill(record.pid, 0);
      return record.pid;
    } catch {}
  }
  return null;
}

async function gone(pid: number, within: number): Promise<boolean> {
  const deadline = Date.now() + within;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await sleep(100);
  }
  return false;
}

async function stopped(pid: number): Promise<void> {
  if (await gone(pid, RELOAD_STOP_LIMIT_MS)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {}
  await gone(pid, RELOAD_STOP_LIMIT_MS);
}

async function askDaemon(cmd: "version" | "reload"): Promise<DaemonReply | null> {
  let socket: net.Socket;
  try {
    socket = await connectDaemon();
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    const settle = (reply: DaemonReply | null) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(reply);
    };
    const timer = setTimeout(() => settle(null), DAEMON_STOP_LIMIT_MS);
    nextReply(socket, settle);
    socket.once("close", () => settle(null));
    socket.write(`${JSON.stringify({ cmd })}\n`);
  });
}

async function reloadCommand(): Promise<number> {
  const reply = await askDaemon("reload");
  if (!reply?.pid) {
    // fixme: placeholder copy
    process.stdout.write("no browsers are open\n");
    return 0;
  }
  await stopped(reply.pid);
  const count = reply.sessions ?? 0;
  if (count > 0) (await daemonSocket()).destroy();
  // fixme: placeholder copy
  process.stdout.write(count === 0 ? "no browsers are open\n" : `reloaded ${count} open ${count === 1 ? "browser" : "browsers"}\n`);
  return 0;
}

async function relaunch(pid: number, args: string[]): Promise<never> {
  holdScreen();
  await stopped(pid);
  const command = [...clientLaunchCommand("open", []).slice(0, -1), ...args];
  fs.accessSync(command[0], fs.constants.X_OK);
  const env: NodeJS.ProcessEnv = { ...process.env, [RELOADED_ENV]: JSON.stringify({ tunnel: openTunnel } satisfies Reloaded) };
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  return process.execve!(command[0], command, env);
}

async function daemonStopped(within: number): Promise<void> {
  const deadline = Date.now() + within;
  while (Date.now() < deadline) {
    try {
      (await connectDaemon()).destroy();
    } catch {
      return;
    }
    await sleep(50);
  }
}

async function shutdownDaemon(): Promise<number> {
  let socket: net.Socket | null = null;
  try {
    socket = await connectDaemon();
  } catch {}
  const pid = await daemonPid();
  if (!socket) {
    if (pid === null) {
      process.stdout.write("no daemon running\n");
      return 0;
    }
    return kill(pid, "it was not listening");
  }
  const answer = await new Promise<DaemonReply | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), 2500);
    const settle = (value: DaemonReply | null) => {
      clearTimeout(timer);
      resolve(value);
    };
    nextReply(socket!, settle);
    socket!.once("close", () => settle({ ok: true }));
    socket!.write('{"cmd":"shutdown"}\n');
  });
  socket.destroy();
  if (answer === null) {
    if (pid === null) fail("the daemon did not answer and no browser names its process");
    return kill(pid, "it did not answer");
  }
  await daemonStopped(DAEMON_STOP_LIMIT_MS);
  const browsers = answer.sessions ?? 0;
  process.stdout.write(
    browsers === 0 ? "daemon stopped\n" : `daemon stopped, with ${browsers} open\n`,
  );
  return 0;
}

async function kill(pid: number, why: string): Promise<number> {
  process.kill(pid, "SIGTERM");
  if (!(await gone(pid, 2000))) process.kill(pid, "SIGKILL");
  process.stdout.write(`daemon stopped, killed ${pid} because ${why}\n`);
  return 0;
}

async function showHere(start: (tty: string) => Promise<{ socket: net.Socket; reply: DaemonReply }>): Promise<never> {
  const tty = process.env.PIXEL_TTY ?? ownTtyPath();
  if (!tty) throw new Error("not running on a tty");
  const { socket, reply } = await start(tty);
  if (reply.ok === false || !reply.session) {
    socket.destroy();
    throw new Error(reply.error ?? "daemon refused the session");
  }
  handScreenOver();
  let reloading = false;
  nextReply(socket, (message) => {
    if (message.event === "closed") process.exit(message.code ?? 0);
    if (message.event !== "reload") return;
    reloading = true;
    void relaunch(message.pid!, message.args!).catch((error) =>
      // fixme: placeholder copy
      fail(`could not reload the browser: ${error instanceof Error ? error.message : String(error)}${savedTabsHint(message.args!)}`),
    );
  });
  socket.on("close", () => {
    if (!reloading) process.exit(0);
  });
  socket.on("error", () => {
    if (!reloading) process.exit(1);
  });
  process.on("SIGWINCH", () => {
    try {
      socket.write('{"cmd":"resize"}\n');
    } catch {}
  });
  const requestClose = () => {
    if (reloading) process.exit(0);
    try {
      socket.write('{"cmd":"close","terminalClosed":true}\n');
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 2000);
  };
  process.on("SIGINT", requestClose);
  process.on("SIGTERM", requestClose);
  process.on("SIGHUP", requestClose);
  return new Promise<never>(() => {});
}

function savedTabsHint(argv: string[]): string {
  const restore = argv.find((arg) => arg.startsWith("--restore="));
  // fixme: placeholder copy
  return restore ? `\nYour tabs are saved. To open them again, run: terminal-browser open ${restore}` : "";
}

async function openHere(argv: string[]): Promise<never> {
  await sshSetup(argv).catch((error) =>
    fail(error instanceof Error ? error.message : String(error)),
  );
  return showHere((tty) => openSession(argv, tty)).catch((error) => {
    // fixme: placeholder copy
    return fail(`could not start the browser: ${error instanceof Error ? error.message : String(error)}${savedTabsHint(argv)}`);
  });
}

function flagEq(argv: string[], flag: string): string | undefined {
  return argv.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1);
}

function useKeptTunnel(argv: string[], tunnel: KeptTunnel): boolean {
  const check = spawnSync("ssh", ["-S", tunnel.controlPath, "-O", "check", tunnel.destination], { stdio: "ignore", timeout: 5000 });
  if (check.status !== 0) return false;
  process.on("exit", () => stopSshTunnel(tunnel));
  argv.push(`--socks-port=${tunnel.socksPort}`);
  openTunnel = tunnel;
  return true;
}

async function sshSetup(argv: string[]): Promise<SshSession | null> {
  const target = flagEq(argv, "--ssh");
  if (!target) return null;
  if (reloaded?.tunnel && useKeptTunnel(argv, reloaded.tunnel)) return null;
  releaseScreen();
  const interrupt = () => process.exit(130);
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, interrupt);
  const session = await connectSsh({ target, status: (line) => process.stdout.write(`ssh: ${line}\n`) });
  argv.push(`--socks-port=${session.socksPort}`);
  openTunnel = { ...session.tunnel, socksPort: session.socksPort };
  for (const signal of signals) process.removeListener(signal, interrupt);
  return session;
}

async function attachSession(key: string, tty: string): Promise<{ socket: net.Socket; reply: DaemonReply }> {
  const socket = reloaded ? await daemonSocket() : await connectDaemon();
  const reply = await new Promise<DaemonReply>((resolve, reject) => {
    nextReply(socket, resolve);
    socket.once("close", () => reject(new Error("the browser closed the connection")));
    socket.write(`${JSON.stringify({ cmd: "attach", key, tty, env: process.env, cwd: process.cwd() })}\n`);
  });
  return { socket, reply };
}

const DIRECTIONS: Direction[] = ["right", "left", "down", "up"];

function isDirection(value: string): value is Direction {
  return (DIRECTIONS as string[]).includes(value);
}

function takeSplitFlag(args: string[]): Direction | null {
  const raw = takeFlag(args, "--split");
  if (raw === undefined) return null;
  if (!isDirection(raw)) fail(`invalid --split ${raw} (right, left, down, up)`);
  return raw;
}

function takeSizeFlag(args: string[]): number | null {
  const raw = takeFlag(args, "--size");
  if (raw === undefined || raw === null) return null;
  const size = Number(raw);
  if (!Number.isFinite(size) || size < 0.2 || size > 0.95) {
    fail(`invalid --size ${raw} (fraction between 0.2 and 0.95)`);
  }
  return size;
}





async function splitWith(terminal: Terminal, direction: Direction, command: string[], size: number | null): Promise<void> {
  const from = await terminal.getCurrentPane?.({ tty: ownTtyPath() ?? callerTty().path, cwd: process.cwd() });
  if (!from) fail(`could not work out which ${terminal.name} pane you are in`);
  await terminal.split!({ from, direction, command, size, tty: ownTtyPath() ?? callerTty().path });
}

async function launchInSplit(
  terminal: Terminal,
  direction: Direction,
  argv: string[],
  size?: number | null,
): Promise<InstanceRecord> {
  const before = new Set((await instances()).map(recordKey));
  await splitWith(terminal, direction, clientLaunchCommand("open", argv), size ?? null);
  // ssh auth prompts run inside the new pane first
  const patience = argv.some((arg) => arg.startsWith("--ssh=")) ? 600_000 : 20_000;
  const deadline = Date.now() + patience;
  while (Date.now() < deadline) {
    const fresh = (await instances()).find((record) => !before.has(recordKey(record)));
    if (fresh) {
      return fresh;
    }
    await sleep(50);
  }
  fail(`browser did not register within ${Math.round(patience / 1000)}s (is the split open?)`);
}

let asked: Promise<TerminalCheck> | null = null;

function currentTerminal(): Promise<TerminalCheck> {
  const socket = terminalSocket(process.env);
  asked ??= checkTerminal(socket ? socketTerminal(socket) : detect());
  return asked;
}

function listBrowsers(found: Browser[]): string {
  return found.map((browser) => `  ${describe(browser)}`).join("\n");
}

function chooseBrowser(found: Browser[], key: string | undefined): Browser | undefined {
  const here = key
    ? found.filter((browser) => recordKey(browser) === key)
    : found.filter((browser) => browser.inCurrentTab);
  if (key && here.length === 0) fail(`no browser ${key}. Running:\n${listBrowsers(found)}`);
  if (here.length > 1) {
    fail(`${here.length} browsers in this tab, so say which with --browser:\n${listBrowsers(here)}`);
  }
  return here[0];
}

function localFileOrUrl(arg: string): string {
  if (fs.existsSync(arg)) return path.resolve(arg);
  const { file, anchor } = splitLineAnchor(arg);
  return fs.existsSync(file) ? `${path.resolve(file)}${anchor}` : arg;
}

async function newTabCommand(typed: string | undefined, key: string | undefined): Promise<number> {
  const url = typed === undefined ? undefined : localFileOrUrl(typed);
  const check = await currentTerminal();
  const found = await browsers(check.terminal);
  const target = chooseBrowser(key ? found : found.filter((browser) => !browser.headless || browser.attached), key);
  if (target) {
    const where = url ? { cmd: "open-tab", url, cwd: process.cwd() } : { cmd: "open-tab" };
    const opened = (await control(target.socket, where)) as { openedTab?: number };
    reportOpened(recordKey(target), opened.openedTab);
    return 0;
  }
  await requireGraphicsToOpen(check);
  const argv = url ? [url] : [];
  if (interactiveTty()) return openHere(argv);
  if (!canSplit(check.terminal)) fail(cannotOpenPanes(check.terminal));
  argv.push("--split-dir=right");
  const tty = ownTtyPath() ?? callerTty().path;
  if (tty) argv.push(`--parent-tty=${tty}`);
  reportOpened(recordKey(await launchInSplit(check.terminal!, "right", argv, null)));
  return 0;
}

const BROWSING_DATA_NAMES: Record<string, string> = {
  history: "recently visited sites",
  siteData: "cookies and site data",
  cache: "cached images and files",
};

function clearSummary(kinds: string[]): string {
  const shown = kinds.length > 0 ? kinds : Object.keys(BROWSING_DATA_NAMES);
  const what = shown.map((kind) => BROWSING_DATA_NAMES[kind]).join(", and ");
  return `This clears ${what}${shown.length > 1 ? "," : ""} for every site in every terminal-browser window${shown.includes("siteData") ? ", signing you out" : ""}.`;
}

async function confirmClear(summary: string): Promise<boolean> {
  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise<string>((resolve) => {
    ask.question(`${summary} Continue? [y/N] `, resolve);
    ask.on("close", () => resolve("n"));
  });
  ask.close();
  return /^(y|yes)$/i.test(answer.trim());
}

async function clearBrowsingDataCommand(args: string[]): Promise<number> {
  const key = takeFlag(args, "--browser");
  const confirmed = takeBoolFlag(args, "--yes") || takeBoolFlag(args, "-y");
  const kinds = [
    ...(takeBoolFlag(args, "--history") ? ["history"] : []),
    ...(takeBoolFlag(args, "--cookies") ? ["siteData"] : []),
    ...(takeBoolFlag(args, "--cache") ? ["cache"] : []),
  ];
  if (args.length > 0) fail(`unexpected ${args[0]} (see terminal-browser clear-browsing-data --help)`);
  const found = await browsers((await currentTerminal()).terminal);
  const target = chooseBrowser(found, key) ?? (found.length === 1 ? found[0] : undefined);
  if (!target) {
    if (found.length === 0) fail("no browser is open, so there is nothing to clear");
    fail(`no browser in this terminal tab, so say which with --browser:\n${listBrowsers(found)}`);
  }
  if (!confirmed) {
    const summary = clearSummary(kinds);
    if (!process.stdin.isTTY) fail(`${summary}\nPass --yes to confirm when not running interactively.`);
    if (!(await confirmClear(summary))) {
      process.stdout.write("cancelled\n");
      return 0;
    }
  }
  const reply = (await control(target.socket, {
    cmd: "clear-browsing-data",
    ...(kinds.length > 0 ? { kinds } : {}),
  })) as { cleared: string[] };
  process.stdout.write(`cleared ${reply.cleared.map((kind) => BROWSING_DATA_NAMES[kind] ?? kind).join(", and ")}\n`);
  return 0;
}

function unsupportedGraphicsMessage(color: boolean, suggestHeadless: boolean): string {
  const sgr = (code: string, text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  return [
    "",
    `  ${sgr("1", "Unsupported terminal: this terminal cannot display graphics")}`,
    "",
    `  ${sgr("2", "We recommend Ghostty:")}`,
    `  ${sgr("4", "https://ghostty.org/download")}`,
    "",
    `  ${sgr("2", "Note: any terminal that supports the kitty graphics protocol is supported")}`,
    "",
    ...(suggestHeadless ? [`  ${sgr("2", "To use the browser headlessly, pass --headless to the CLI")}`, ""] : []),
  ].join("\n");
}

async function requireGraphics(check: TerminalCheck, suggestHeadless = true) {
  if (!check.passthrough && check.terminal) {
    if (interactiveTty() && (await askToAllowPassthrough(check.terminal))) {
      asked = checkTerminal(check.terminal);
      return requireGraphics(await asked, suggestHeadless);
    }
    process.stderr.write(`terminal-browser: ${passthroughHint(check.terminal)}`);
    process.exit(1);
  }
  if (check.graphics !== "unsupported") return;
  process.stderr.write(unsupportedGraphicsMessage(process.stderr.isTTY === true, suggestHeadless));
  process.exit(1);
}

const NO_TERMINAL =
  "Non interactive terminal session detected, could not open browser. To run terminal-browser headlessly, pass --headless to the CLI";

async function requireGraphicsToOpen(check: TerminalCheck) {
  const couldOpenPane = check.graphics !== "unsupported" && canSplit(check.terminal);
  if (!couldOpenPane && !ownTtyPath()) {
    const { path: tty, denied } = callerTty();
    const pty = tty && /^\/dev\/(pts\/|ttys)/.test(tty);
    if (!pty && !denied) {
      process.stderr.write(`${NO_TERMINAL}\n`);
      process.exit(1);
    }
  }
  await requireGraphics(check);
}

const DEFAULT_VIEWPORT = { width: 1440, height: 900 };

function takeViewportFlag(args: string[]): HeadlessOptions["viewport"] | null {
  const raw = takeFlag(args, "--viewport");
  if (raw === undefined) return null;
  const match = /^(\d+)x(\d+)$/.exec(raw);
  const [width, height] = [Number(match?.[1]), Number(match?.[2])];
  if (!match || [width, height].some((side) => side < 200 || side > 8192)) {
    fail(`invalid --viewport ${raw} (<width>x<height> in CSS pixels, each from 200 to 8192)`);
  }
  return { width, height };
}

async function openHeadless(args: string[]): Promise<void> {
  const viewport = takeViewportFlag(args) ?? DEFAULT_VIEWPORT;
  for (const flag of ["--split", "--size", "--transparent"]) {
    if (args.includes(flag)) fail(`${flag} cannot be used with --headless`);
  }
  takeSshFlags(args);
  takeExtensionFlags(args);
  rejectUnknownFlags(args);
  onlyOneUrl(args);
  const argv = withLocalFiles(args);
  const tty = callerTty().path;
  if (tty) argv.push(`--parent-tty=${tty}`);
  const ssh = await sshSetup(argv);
  const { socket, reply } = await openSession(argv, null, { viewport, tunnel: ssh?.tunnel ?? null });
  socket.destroy();
  if (!reply.ok || !reply.session) fail(`could not start the browser: ${reply.error ?? "daemon refused the session"}`);
  ssh?.leaveRunning();
  process.stdout.write(`browser id: ${reply.session}\n`);
}

async function headlessBrowser(key: string | undefined): Promise<Browser> {
  const found = await browsers((await currentTerminal()).terminal);
  const headless = found.filter((browser) => browser.headless);
  const target = chooseBrowser(key ? found : headless, key);
  if (target && !target.headless) fail(`could not attach ${key}: ${key} is already opened`);
  if (target) return target;
  if (headless.length === 0) fail("no headless browsers running");
  return fail(`browser id required. Running:\n${listBrowsers(headless)}`);
}

const ATTACH_LIMIT_MS = 20_000;

async function attachCommand(args: string[]): Promise<number> {
  const split = takeSplitFlag(args);
  const size = takeSizeFlag(args);
  if (size !== null && !split) fail("--size only applies to a split (--split <direction>)");
  if (args.length > 1 || args[0]?.startsWith("-")) fail(`unexpected ${args.at(-1)} (see terminal-browser attach --help)`);
  if (reloaded) return attachHere(args[0]);
  const browser = await headlessBrowser(args[0]);
  const key = recordKey(browser);
  if (browser.attached) fail(`${key} is already attached in another pane`);
  if (process.env.PIXEL_EMBED) return attachHere(key);
  const check = await currentTerminal();
  await requireGraphics(check, false);
  if (!split && interactiveTty()) return attachHere(key);
  if (!canSplit(check.terminal)) fail(cannotOpenPanes(check.terminal));
  await splitWith(check.terminal!, split ?? "right", clientLaunchCommand("attach", [key]), size);
  const deadline = Date.now() + ATTACH_LIMIT_MS;
  while (Date.now() < deadline) {
    const shown = (await browsers(check.terminal)).find((browser) => recordKey(browser) === key);
    if (!shown) fail(`${key} closed before attaching`);
    if (shown.attached) {
      process.stdout.write(`attached ${key}\n`);
      return 0;
    }
    await sleep(50);
  }
  return fail(`timed out attaching ${key}`);
}

function attachHere(key: string): Promise<never> {
  return showHere((tty) => attachSession(key, tty)).catch((error) =>
    fail(`could not attach ${key}: ${error instanceof Error ? error.message : String(error)}`),
  );
}

async function closeCommand(args: string[]): Promise<number> {
  const [key] = args;
  if (!key || args.length > 1) fail("browser id required (see terminal-browser ls --all)");
  const target = chooseBrowser(await browsers((await currentTerminal()).terminal), key)!;
  await control(target.socket, { cmd: "close" });
  process.stdout.write(`closed ${key}\n`);
  return 0;
}

function onlyOneUrl(args: string[]): void {
  const positionals = args.filter((arg) => !arg.startsWith("-"));
  if (positionals.length > 1) {
    fail(`unexpected ${positionals[1]} (one url; --split <direction> opens a new pane)`);
  }
}

const BROWSER_FLAGS = [
  "--allow-clipboard-read",
  "--transparent",
  "--ssh=",
  "--load-extension=",
  "--split-dir=",
  "--parent-tty=",
  "--restore=",
];

const APP_MODE_FLAGS = [
  "--app-mode",
  "--preload",
  "--main-script",
  "--app-name",
  "--app-id",
  "--open-tabs-in-popup-stack",
  "--no-toolbar",
  "--no-shortcuts",
  "--no-context-menu",
  "--no-overlays",
  "--no-frame",
];

function rejectUnknownFlags(args: string[]) {
  for (const arg of args) {
    if (!arg.startsWith("-")) continue;
    const name = arg.split("=")[0];
    if (APP_MODE_FLAGS.includes(name)) {
      fail(
        `${name} is deprecated: app mode was removed from terminal-browser. If you are building an app, you should migrate to https://github.com/zenbu-labs/pixel`,
      );
    }
    const known = BROWSER_FLAGS.some((flag) =>
      flag.endsWith("=") ? arg.startsWith(flag) : arg === flag,
    );
    if (!known) fail(`unknown option ${name} (terminal-browser open --help)`);
  }
}

function takeSshFlags(args: string[]): void {
  if (args.some((arg) => /^--ssh-bundle(-dir)?(=|$)/.test(arg))) {
    fail(
      "--ssh-bundle and --ssh-bundle-dir are no longer part of terminal-browser. If you are building an app, you should migrate to https://github.com/zenbu-labs/pixel",
    );
  }
  const ssh = takeFlag(args, "--ssh");
  if (ssh !== undefined) args.push(`--ssh=${ssh}`);
  const target = args.find((arg) => arg.startsWith("--ssh="))?.slice("--ssh=".length);
  try {
    if (target) validateSshTarget(target);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function takeExtensionFlags(args: string[]): void {
  const directories: string[] = [];
  for (let dir = takeFlag(args, "--load-extension"); dir !== undefined; dir = takeFlag(args, "--load-extension")) directories.push(dir);
  for (let at = args.length - 1; at >= 0; at--) {
    if (args[at].startsWith("--load-extension=")) directories.unshift(args.splice(at, 1)[0].slice("--load-extension=".length));
  }
  if (directories.length === 0) return;
  if (flagEq(args, "--ssh") !== undefined) fail("--load-extension cannot be used with --ssh");
  for (const directory of directories) {
    const dir = path.resolve(directory);
    if (!fs.existsSync(path.join(dir, "manifest.json"))) fail(`no manifest.json in ${dir}`);
    args.push(`--load-extension=${dir}`);
  }
}

function requirePaneAccess(): void {
  const refusal = sandboxRefusal();
  if (refusal) fail(refusal);
}

function withLocalFiles(args: string[]): string[] {
  return args.map((arg) => (arg.startsWith("-") ? arg : localFileOrUrl(arg)));
}

async function claimLaunch(token: string): Promise<string[]> {
  const reply = await new Promise<{ ok?: boolean; argv?: unknown } | null>((resolve) => {
    connectDaemon().then((socket) => {
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(null);
      }, 10_000);
      nextReply(socket, (line) => {
        clearTimeout(timer);
        socket.end();
        resolve(line as unknown as { ok?: boolean; argv?: unknown });
      });
      socket.write(`${JSON.stringify({ cmd: "claim-launch", token })}\n`);
    }, () => resolve(null));
  });
  const argv = reply?.ok && Array.isArray(reply.argv) ? reply.argv.filter((arg): arg is string => typeof arg === "string") : null;
  if (!argv) fail("this pane's browser launch expired or was already used");
  return argv;
}

async function openCommand(args: string[]) {
  requirePaneAccess();
  if (reloaded) return openHere(args);
  const launch = process.env[LAUNCH_ENV];
  if (launch && args.length === 0) return openHere(await claimLaunch(launch));
  if (takeBoolFlag(args, "--headless")) return openHeadless(args);
  if (args.includes("--viewport")) fail("must pass --headless when using --viewport");
  if (process.env.PIXEL_EMBED) {
    takeExtensionFlags(args);
    rejectUnknownFlags(args);
    return openHere(withLocalFiles(args));
  }
  const split = takeSplitFlag(args);
  const size = takeSizeFlag(args);
  if (size !== null && !split) fail("--size only applies to a split (--split <direction>)");
  takeSshFlags(args);
  takeExtensionFlags(args);
  rejectUnknownFlags(args);
  onlyOneUrl(args);
  await requireGraphicsToOpen(await currentTerminal());
  const argv = withLocalFiles(args);
  if (!split && interactiveTty()) {
    return openHere(argv);
  }
  const terminal = (await currentTerminal()).terminal;
  const direction = split ?? "right";
  if (!canSplit(terminal)) fail(cannotOpenPanes(terminal));
  const own = ownTtyPath();
  const caller = own ? null : callerTty();
  if (caller?.denied) {
    const refusal = deniedRefusal();
    if (refusal) fail(refusal);
  }
  const tty = own ?? caller?.path ?? null;
  argv.push(`--split-dir=${direction}`);
  if (tty) argv.push(`--parent-tty=${tty}`);
  reportOpened(recordKey(await launchInSplit(terminal!, direction, argv, size)));
}

function splitPassthrough(args: string[]): { own: string[]; passthrough: string[] } {
  const at = args.indexOf("--");
  if (at < 0) return { own: args, passthrough: [] };
  return { own: args.slice(0, at), passthrough: args.slice(at + 1) };
}

function takeTabFlag(args: string[]): number | undefined {
  const raw = takeFlag(args, "--tab");
  if (raw === undefined) return undefined;
  const id = Number(raw.replace(/^t/, ""));
  if (!Number.isInteger(id)) fail(`invalid --tab ${raw} (a tab id from terminal-browser ls)`);
  return id;
}

function asksForHelp(args: string[]): boolean {
  const end = args.indexOf("--");
  const own = end < 0 ? args : args.slice(0, end);
  return own.includes("--help") || own.includes("-h");
}

function helpCommand(topic: string | undefined): number {
  if (!topic) {
    process.stdout.write(rootHelp());
    return 0;
  }
  const help = commandHelp(topic);
  if (!help) fail(`no help for ${topic} (try ${helpTopics().join(", ")})`);
  process.stdout.write(help);
  return 0;
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "--help" || command === "-h") {
    process.stdout.write(rootHelp());
    return 0;
  }
  if (command === "--version" || command === "-v") {
    process.stdout.write(`terminal-browser ${installedVersion() ?? "dev"}\n`);
    return 0;
  }
  if (command === "capabilities") {
    process.stdout.write(`${JSON.stringify({ capabilities: CAPABILITIES })}\n`);
    return 0;
  }
  if (command === "help") return helpCommand(args[0]);
  if (asksForHelp(args)) {
    process.stdout.write(commandHelp(command) ?? rootHelp());
    return 0;
  }
  if (command !== "setup") ensureSetup();
  if (command === "open") {
    await openCommand(args);
    return 0;
  }
  if (command === "ls") {
    requirePaneAccess();
    const all = takeBoolFlag(args, "--all");
    const json = takeBoolFlag(args, "--json");
    await lsCommand((await currentTerminal()).terminal, all, json);
    return 0;
  }
  if (command === "setup") return setupCommand(electronBinary());
  if (command === "upgrade") return upgradeCommand(async () => (await askDaemon("version"))?.version ?? null);
  if (command === "reload") return reloadCommand();
  if (command === "config") return configCommand(args);
  if (command === "claude-bridge") return claudeBridgeCommand(args);
  if (command === "shutdown") return shutdownDaemon();
  if (command === "extensions") return extensionsCommand(args);
  if (command === "new-tab") {
    requirePaneAccess();
    const key = takeFlag(args, "--browser");
    return newTabCommand(args.find((arg) => !arg.startsWith("-")), key);
  }
  if (command === "attach") {
    requirePaneAccess();
    return attachCommand(args);
  }
  if (command === "close") {
    requirePaneAccess();
    return closeCommand(args);
  }
  if (command === "clear-browsing-data") {
    requirePaneAccess();
    return clearBrowsingDataCommand(args);
  }
  if (command === "action") {
    requirePaneAccess();
    const { own, passthrough } = splitPassthrough(args);
    const options = {
      browserKey: takeFlag(own, "--browser"),
      tabId: takeTabFlag(own),
      targetId: takeFlag(own, "--target"),
      follow: takeBoolFlag(own, "--follow"),
      done: false,
      passthrough,
    };
    if (own[0] === "done") {
      own.shift();
      options.done = true;
      if (passthrough.length > 0) fail("error");
    }
    if (own.length > 0) fail(`unexpected ${own[0]} — put agent-browser arguments after --`);
    return actionCommand((await currentTerminal()).terminal, options);
  }
  const rest = process.argv.slice(2);
  if (asksForHelp(rest)) {
    process.stdout.write(commandHelp("open") ?? rootHelp());
    return 0;
  }
  await openCommand(rest);
  return 0;
}

void main()
  .then((code) => {
    if (code) process.exit(code);
  })
  .catch((error: unknown) => {
    fail(error instanceof Error ? error.message : String(error));
  });
