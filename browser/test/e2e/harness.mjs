import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CLI = path.resolve(import.meta.dirname, "../../../cli/dist/main.js");
export const PAGES = path.resolve(import.meta.dirname, "pages");
export const MAC = process.platform === "darwin";

const REF_SCRIPT = path.resolve(import.meta.dirname, "../../../scripts/agent-browser.sh");

function agentBrowser() {
  if (process.env.TERMINAL_BROWSER_AGENT) return process.env.TERMINAL_BROWSER_AGENT;
  const ref = execFileSync(REF_SCRIPT, ["--ref"], { encoding: "utf8" }).trim();
  const cache = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache");
  const built = path.join(cache, "terminal-browser", "agent-browser", ref, "bin", "agent-browser");
  return fs.existsSync(built) ? built : null;
}

export const AGENT = agentBrowser();

const HOST_TERMINAL = /^(GHOSTTY_|TERMINAL_LAYOUT_|TMUX|KITTY_|ITERM_|WEZTERM_|REX_|CMUX_|HERDR_|HC_|THURM_|SUPACODE_|VSCODE_|ZENBU|PIXEL_|TODE_|TERMINAL_BROWSER_)/;

export function page(name) {
  return path.join(PAGES, name);
}

export function sandbox(extra = {}, options = {}) {
  const dir = fs.mkdtempSync("/tmp/tb-");
  const hostTerminal = Object.fromEntries(
    Object.keys(process.env)
      .filter((key) => HOST_TERMINAL.test(key))
      .map((key) => [key, undefined]),
  );
  const env = {
    ...hostTerminal,
    PIXEL_ELECTRON_APP: process.env.PIXEL_ELECTRON_APP,
    XDG_RUNTIME_DIR: dir,
    TERMINAL_BROWSER_APPDATA: path.join(dir, "appdata"),
    ...extra,
  };
  let home = options.home ?? null;
  const homeEnv = () => ({
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
  });
  return {
    dir,
    env,
    open(launch, args, options = {}) {
      return this.run(launch, ["node", CLI, "open", ...args], options);
    },
    run(launch, command, options = {}) {
      const shared = home ? { isolate: false, env: homeEnv() } : { isolate: true };
      const term = launch(command, {
        cols: 100,
        rows: 30,
        timeout: 20000,
        ...shared,
        ...options,
        env: { ...env, ...shared.env, ...options.env },
      });
      home ??= term.home;
      return term;
    },
    cli(args, extraEnv = {}) {
      if (!home) return Promise.resolve("");
      const childEnv = { PATH: process.env.PATH, ...homeEnv(), ...extraEnv };
      for (const [key, value] of Object.entries(env)) if (value !== undefined) childEnv[key] = value;
      return new Promise((resolve, reject) => {
        execFile("node", [CLI, ...args], { env: childEnv, timeout: 30000 }, (error, stdout, stderr) => {
          if (error) {
            // fixme: placeholder copy
            error.message = `terminal-browser ${args.join(" ")} failed: ${stderr || error.message}`;
            reject(error);
          } else resolve(stdout);
        });
      });
    },
    async browsers() {
      return JSON.parse(await this.cli(["ls", "--all", "--json"])).browsers;
    },
    async cdpUrl() {
      return JSON.parse(await this.cli(["cdp", "--json"])).url;
    },
    daemonLog(lines = 40) {
      const state = home && path.join(home, ".local", "state");
      if (!state || !fs.existsSync(state)) return "(no daemon log)";
      const logs = fs
        .readdirSync(state)
        .filter((name) => name.startsWith("terminal-browser"))
        .map((name) => path.join(state, name, "logs", "stderr.log"))
        .filter((file) => fs.existsSync(file));
      if (logs.length === 0) return "(no daemon log)";
      return logs.map((file) => fs.readFileSync(file, "utf8").split("\n").slice(-lines).join("\n")).join("\n");
    },
    async untilWithLog(check, what, timeout) {
      try {
        return await until(check, what, timeout);
      } catch (error) {
        // fixme: placeholder copy
        error.message = `${error.message}\n\ndaemon log:\n${this.daemonLog()}`;
        throw error;
      }
    },
    async cleanup(afterShutdown = async () => {}) {
      await this.cli(["shutdown"]).catch(() => {});
      await afterShutdown().catch(() => {});
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    },
  };
}

export async function until(check, what, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // fixme: placeholder copy
  throw new Error(`expected ${what} within ${timeout}ms`);
}

export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

let clipboardFree = Promise.resolve();

// Test files run at the same time, in one process, and share the system clipboard, so tests that write to it take turns
export function withClipboard(run) {
  const turn = clipboardFree.then(run);
  clipboardFree = turn.catch(() => {});
  return turn;
}

export async function whilePaused(pid, act) {
  process.kill(pid, "SIGSTOP");
  try {
    await act();
  } finally {
    process.kill(pid, "SIGCONT");
  }
}

export async function expectRestored(term, expect) {
  await expect(term).toHaveExited({ code: 0 });
  const screen = await term.screen();
  expect(screen.altScreen).toBe(false);
  expect(screen.mouseTracking).toBe(false);
}
