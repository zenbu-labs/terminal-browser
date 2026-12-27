#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { appSettings } from "./app-settings";
import { RELAUNCH_FD, RELAUNCH_FD_ENV, readReport, type RelaunchRequest } from "./relaunch";
import { RESUME_LAUNCHER_ENV, RESUME_TOKEN_ENV, type ResumeLauncher } from "./resume";
import { PASSTHROUGH_CONFIG_LINE, RENDERER_ENV, checkTerminal, detect } from "./terminal";
import type { GraphicsSupport } from "./terminal";
import { streamed as isStreamed } from "./terminal/stream";

function fail(message: string): never {
  process.stderr.write(`pixel: ${message}\n`);
  process.exit(1);
}

function resolveEntry(given: string): string {
  const target = path.resolve(given);
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    const manifest = path.join(target, "package.json");
    let main = "index.js";
    if (fs.existsSync(manifest)) {
      const parsed = JSON.parse(fs.readFileSync(manifest, "utf8")) as { main?: string };
      if (parsed.main) main = parsed.main;
    }
    const entry = path.join(target, main);
    if (!fs.existsSync(entry)) {
      fail(`${entry} does not exist. Build your app or point "main" in package.json at the built entry.`);
    }
    return entry;
  }
  if (!fs.existsSync(target)) fail(`no such file ${target}`);
  return target;
}

const TERMINAL_RESET =
  "\x1b\\\x1b[?2026l\x1b_Ga=d,d=A,q=2\x1b\\\x1b[>4;0m\x1b[?2031l\x1b[?2033l\x1b[0m\x1b[0 q" +
  "\x1b[<u\x1b[?2048l\x1b[?2004l\x1b[?1004l\x1b[?1016l\x1b[?1006l\x1b[?1003l\x1b[?25h\x1b[?1049l";

function resetTerminal(tty: string | undefined) {
  let fd = 1;
  try {
    if (tty) fd = fs.openSync(tty, "w");
    fs.writeSync(fd, TERMINAL_RESET);
    execFileSync("stty", ["sane"], { stdio: [fd, "ignore", "ignore"] });
  } catch {}
  if (fd !== 1) fs.closeSync(fd);
}

function logFile(appDir: string): string {
  const state = process.env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state");
  const dir = path.join(state, "pixel", "logs");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${path.basename(appDir)}.stderr.log`);
}

function ownTty(): string {
  try {
    const out = execFileSync("tty", { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" }).trim();
    if (out.startsWith("/dev/")) return out;
  } catch {}
  return fail("could not work out which tty this shell is on");
}

function openStderrWhileTheTerminalIsUp(): void {
  void process.stderr;
}

async function graphicsSupport(): Promise<GraphicsSupport> {
  const terminal = detect();
  const check = await checkTerminal(terminal);
  if (check.passthrough || !terminal) return check.graphics;
  const configPath = terminal.passthroughConfigPath?.() ?? "~/.tmux.conf";
  // fixme: placeholder copy
  process.stdout.write(`pixel: graphics inside tmux need passthrough. To enable it, add this line to ${configPath}\n\n  ${PASSTHROUGH_CONFIG_LINE}\n`);
  process.exit(1);
}

async function main(): Promise<number> {
  openStderrWhileTheTerminalIsUp();
  const args = process.argv.slice(2);
  const passthrough = args.indexOf("--");
  const own = passthrough < 0 ? args : args.slice(0, passthrough);
  const dev = own[0] === "dev";
  if (dev) own.shift();
  const appArgs = passthrough < 0 ? [] : args.slice(passthrough + 1);
  if (own.includes("--help") || own.includes("-h")) {
    process.stdout.write(
      // fixme: placeholder copy
      "usage: pixel [dev] [entry|dir] [-- app args]\n  Runs an app's main file inside the pixel runtime, in this terminal pane.\n  dev downloads the browser engine when a WebView needs it.\n",
    );
    return 0;
  }
  const stray = own.slice(1).find((arg) => arg.startsWith("-")) ?? own.find((arg) => arg.startsWith("-"));
  if (stray) {
    fail(`unknown option ${stray}. pixel takes an entry and nothing else; put your app's arguments after --`);
  }
  if (own.length > 1) fail(`unexpected ${own[1]}; put your app's arguments after --`);
  const entry = resolveEntry(own[0] ?? ".");

  const streamed = isStreamed();
  const ownsTerminal = !streamed && !process.env.PIXEL_EMBED;
  if (ownsTerminal && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    fail("tty required");
  }
  if (ownsTerminal && process.env.TERM === "dumb") {
    // fixme: placeholder copy
    fail("this terminal can't draw full screen apps (TERM=dumb)");
  }
  const tty = streamed ? "" : process.env.PIXEL_EMBED ? (process.env.PIXEL_TTY ?? ownTty()) : (ownTty() ?? process.env.PIXEL_TTY);
  let renderer = process.env[RENDERER_ENV];
  if (ownsTerminal && !renderer && (await graphicsSupport()) === "unsupported") renderer = "cells";

  const { dir, name, settings } = appSettings(entry);
  const launcher: ResumeLauncher = {
    pid: process.pid,
    command: [process.execPath, path.resolve(process.argv[1]!), ...(dev ? ["dev"] : []), entry, "--"],
    cwd: process.cwd(),
  };
  const log = logFile(dir);

  let child: ChildProcess | null = null;
  let terminalClosed = false;
  const forward = (signal: NodeJS.Signals) => () => {
    if (signal === "SIGHUP") terminalClosed = true;
    const target = child;
    try {
      target?.kill(signal);
    } catch {}
    setTimeout(() => {
      try {
        target?.kill("SIGKILL");
      } catch {}
    }, 2000).unref();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, forward(signal));

  const launch = async (launchArgs: string[], extraEnv: Record<string, string>): Promise<{ code: number; relaunch: RelaunchRequest | null }> => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };
    delete env.ELECTRON_RUN_AS_NODE;
    if (!streamed) env.PIXEL_TTY = tty;
    env[RELAUNCH_FD_ENV] = String(RELAUNCH_FD);
    if (dev) env.PIXEL_DEV = "1";
    else delete env.PIXEL_DEV;
    env.PIXEL_BROWSER_SANDBOX = settings.sandbox ? "1" : "0";
    env.PIXEL_BROWSER_NAME ??= name;
    if (ownsTerminal) env[RESUME_LAUNCHER_ENV] = JSON.stringify(launcher);
    else delete env[RESUME_TOKEN_ENV];
    if (renderer) env[RENDERER_ENV] = renderer;
    const stderr = fs.openSync(log, "a");
    const spawned = spawn(process.execPath, [entry, ...launchArgs], {
      stdio: [streamed ? "ignore" : "inherit", streamed ? "ignore" : "inherit", stderr, "pipe"],
      env,
    });
    child = spawned;
    let reported = "";
    const code = await new Promise<number>((resolve) => {
      let ended = false;
      const end = (code: number) => {
        if (ended) return;
        ended = true;
        if (code && !terminalClosed) process.stderr.write(`pixel crashed (exit code ${code}). Full logs: ${log}\n`);
        resolve(code);
      };
      spawned.stdio[RELAUNCH_FD]?.on("data", (chunk: Buffer) => {
        reported += chunk.toString("utf8");
        const { relaunch, exited } = readReport(reported);
        if (exited !== null && !relaunch) end(exited);
      });
      spawned.on("error", (error) => {
        process.stderr.write(`pixel: could not start app: ${error.message}\n`);
        resolve(1);
      });
      spawned.on("close", (code, signal) => {
        if (signal && !terminalClosed && !streamed && !process.env.PIXEL_EMBED) resetTerminal(tty);
        if (signal) resolve(128);
        else end(code ?? 0);
      });
    });
    fs.closeSync(stderr);
    return { code, relaunch: readReport(reported).relaunch };
  };

  let run = await launch(appArgs, {});
  while (run.relaunch && !terminalClosed) run = await launch(run.relaunch.args, run.relaunch.env ?? {});
  return run.code;
}

void main().then(
  (code) => process.exit(code),
  (error: unknown) => fail(error instanceof Error ? error.message : String(error)),
);
