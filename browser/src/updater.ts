import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  ConfigStore,
  LOGS_DIR,
  SETTINGS_FILE,
  SHORTCUTS_FILE,
  fetchLatestRelease,
  installedByHomebrew,
  installedChannel,
  installedVersion,
  nextVersion,
} from "shared";

const CHECK_MS = 60 * 60_000;
const INSTALLED_POLL_MS = 15_000;
const RETRY_FAILED_MS = 24 * 60 * 60_000;
const FAILED_FILE = path.join(LOGS_DIR, "update-failed");

export interface UpdateState {
  latest: string | null;
  ready: string | null;
}

function checksAllowed(): boolean {
  const loaded = new ConfigStore({ settings: SETTINGS_FILE, shortcuts: SHORTCUTS_FILE }).load();
  return loaded.settings?.["updates.check"] !== "off";
}

function failedRecently(version: string): boolean {
  try {
    return fs.readFileSync(FAILED_FILE, "utf8") === version && Date.now() - fs.statSync(FAILED_FILE).mtimeMs < RETRY_FAILED_MS;
  } catch {
    return false;
  }
}

function runInstaller(url: string): Promise<boolean> {
  const log = fs.openSync(path.join(LOGS_DIR, "update.log"), "w");
  try {
    const child = spawn("bash", ["-c", 'set -o pipefail; curl -fsSL "$1" | bash', "bash", url], {
      detached: true,
      stdio: ["ignore", log, log],
      env: { ...process.env, TERMINAL_BROWSER_SKIP_SETUP: "1" },
    });
    child.unref();
    return new Promise((resolve) => {
      child.once("error", () => resolve(false));
      child.once("exit", (code) => resolve(code === 0));
    });
  } finally {
    fs.closeSync(log);
  }
}

export class Updater {
  private readonly version = installedVersion();
  private readonly listeners = new Set<() => void>();
  private current: UpdateState = { latest: null, ready: null };

  get state(): UpdateState {
    return this.current;
  }

  start() {
    if (!this.version) return;
    this.lookForInstalled();
    setInterval(() => this.lookForInstalled(), INSTALLED_POLL_MS);
    void this.check();
    setInterval(() => void this.check(), CHECK_MS);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(next: UpdateState) {
    if (next.latest === this.current.latest && next.ready === this.current.ready) return;
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }

  private lookForInstalled() {
    const next = nextVersion();
    this.set({ ...this.current, ready: next !== this.version ? next : null });
  }

  private async check() {
    if (!checksAllowed()) return;
    try {
      const latest = await fetchLatestRelease(installedChannel(), AbortSignal.timeout(5000));
      if (latest.version === (this.current.ready ?? this.version)) return;
      this.set({ ...this.current, latest: latest.version });
      if (installedByHomebrew() || failedRecently(latest.version)) return;
      if (!(await runInstaller(latest.install))) fs.writeFileSync(FAILED_FILE, latest.version);
      this.lookForInstalled();
    } catch {}
  }
}
