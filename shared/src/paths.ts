import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();


function base(variable: string, fallback: string): string {
  const value = process.env[variable];
  return value && path.isAbsolute(value) ? value : path.join(HOME, fallback);
}

const DATA_HOME = base("XDG_DATA_HOME", ".local/share");
const STATE_HOME = base("XDG_STATE_HOME", ".local/state");
const CACHE_HOME = base("XDG_CACHE_HOME", ".cache");
const CONFIG_HOME = base("XDG_CONFIG_HOME", ".config");

function installRoot(): { root: string; dev: boolean } {
  const dist = process.env.TERMINAL_BROWSER_DIST_ROOT;
  if (dist) return { root: physical(dist), dev: false };
  for (let dir = __dirname; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return { root: dir, dev: true };
  }
  return { root: physical(__dirname), dev: true };
}

function physical(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return dir;
  }
}

export const INSTALL_ROOT = installRoot();

function stableIdentity(root: string): string {
  return root
    .replace(/([/\\]Caskroom[/\\]terminal-browser[/\\])[^/\\]+/, "$1")
    .replace(/([/\\]terminal-browser[/\\])builds[/\\][^/\\]+$/, "$1app");
}

const suffix = crypto.createHash("sha256").update(stableIdentity(INSTALL_ROOT.root)).digest("hex").slice(0, 8);

export const APP_DIR_NAME = `terminal-browser${INSTALL_ROOT.dev ? "-dev" : ""}-${suffix}`;

export const DATA_DIR = path.join(DATA_HOME, APP_DIR_NAME);
export const LOGS_DIR = path.join(STATE_HOME, APP_DIR_NAME, "logs");
export const RESUME_DIR = path.join(STATE_HOME, APP_DIR_NAME, "resume");
export const FAVICONS_DIR = path.join(CACHE_HOME, APP_DIR_NAME, "favicons");
const UNIX_SOCKET_PATH_MAX = 103;
const LONGEST_SOCKET_NAME = "instances/4194304-9999.sock";

const PREFERRED_SOCKETS_DIR = path.join(process.env.XDG_RUNTIME_DIR ?? STATE_HOME, APP_DIR_NAME);
const SOCKETS_IN_TMP = Buffer.byteLength(path.join(PREFERRED_SOCKETS_DIR, LONGEST_SOCKET_NAME)) > UNIX_SOCKET_PATH_MAX;

function tmpSocketsDir(): string {
  const id = crypto.createHash("sha256").update(PREFERRED_SOCKETS_DIR).digest("hex").slice(0, 8);
  return path.join("/tmp", `tb-${os.userInfo().uid}-${id}`);
}

export const SOCKETS_DIR = SOCKETS_IN_TMP ? tmpSocketsDir() : PREFERRED_SOCKETS_DIR;
export const INSTANCES_DIR = path.join(SOCKETS_DIR, "instances");
export const agentBrowserSession = (browserKey: string) => `tb-${browserKey}`;
export const DAEMON_SOCKET = path.join(SOCKETS_DIR, "daemon.sock");
export const DAEMON_START_LOCK = path.join(SOCKETS_DIR, "daemon-start.lock");
export const RELOAD_FILE = path.join(SOCKETS_DIR, "reload.json");
export const DB_FILE = path.join(DATA_DIR, "terminal-browser.db");
export const EXTENSIONS_DIR = path.join(DATA_DIR, "extensions");

function configDir(): string {
  const override = process.env.TERMINAL_BROWSER_CONFIG_DIR;
  return override && path.isAbsolute(override) ? override : path.join(CONFIG_HOME, "terminal-browser");
}

export const CONFIG_DIR = configDir();
export const SETTINGS_FILE = path.join(CONFIG_DIR, "settings.json");
export const SHORTCUTS_FILE = path.join(CONFIG_DIR, "shortcuts.json");

export function ensureSocketsDir(): void {
  fs.mkdirSync(SOCKETS_DIR, { recursive: true, mode: 0o700 });
  if (!SOCKETS_IN_TMP) return;
  const stat = fs.lstatSync(SOCKETS_DIR);
  if (!stat.isDirectory() || stat.uid !== os.userInfo().uid) {
    throw new Error("permission error: Failed to spawn agent browser. Was this terminal-browser instance installed by a different user?");
  }
  if ((stat.mode & 0o077) !== 0) fs.chmodSync(SOCKETS_DIR, 0o700);
}

export function ensureDataDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, "install"), `${INSTALL_ROOT.root}\n`);
}
