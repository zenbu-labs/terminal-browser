import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { adjacentPane, paneById, shellQuote } from "../shared";
import type { PaneRect } from "../shared";
import type { Detect, Pane, PaneDetails } from "../terminal";

export const PASSTHROUGH_CONFIG_LINE = "set -g allow-passthrough on";

const SPLIT_FLAG = { right: "-h", left: "-h", down: "-v", up: "-v" } as const;

export const tmux: Detect = (env, run) => {
  if (!env.TMUX) return null;

  const tmux = (args: string[]) => run("tmux", args);

  async function panes(): Promise<Pane[]> {
    const listing = await tmux([
      "list-panes",
      "-a",
      "-F",
      "#{session_name}\t#{window_id}\t#{pane_id}\t#{pane_title}",
    ]);
    const panes: Pane[] = [];
    for (const line of listing.split("\n")) {
      if (!line.trim()) continue;
      const [session, window, pane, ...title] = line.split("\t");
      panes.push({ id: pane, tab: `${session}:${window}` });
    }
    return panes;
  }

  async function listPanes(): Promise<PaneDetails[]> {
    const listing = await tmux([
      "list-panes",
      "-a",
      "-F",
      "#{session_name}\t#{window_id}\t#{pane_id}\t#{pane_tty}",
    ]);
    const panes: PaneDetails[] = [];
    for (const line of listing.split("\n")) {
      if (!line.trim()) continue;
      const [session, window, pane, tty] = line.split("\t");
      panes.push({ id: pane, tab: `${session}:${window}`, tty: tty || null, command: null });
    }
    return panes;
  }

  async function userClient(): Promise<string | null> {
    const listing = await tmux(["list-clients", "-F", "#{client_tty}\t#{client_flags}\t#{client_activity}"]);
    let best: { tty: string; focused: boolean; activity: number } | null = null;
    for (const line of listing.split("\n")) {
      if (!line.trim()) continue;
      const [tty, flags, activity] = line.split("\t");
      const client = { tty, focused: (flags ?? "").split(",").includes("focused"), activity: Number(activity) || 0 };
      if (!best || (client.focused && !best.focused) || (client.focused === best.focused && client.activity > best.activity)) {
        best = client;
      }
    }
    return best?.tty ?? null;
  }

  async function neighbor(from: Pane, direction: "right" | "left" | "down" | "up"): Promise<Pane | null> {
    const listing = await tmux([
      "list-panes",
      "-t",
      from.id,
      "-F",
      "#{pane_id}\t#{pane_left}\t#{pane_top}\t#{pane_right}\t#{pane_bottom}",
    ]);
    const rects: PaneRect[] = [];
    for (const line of listing.split("\n")) {
      if (!line.trim()) continue;
      const [id, left, top, right, bottom] = line.split("\t");
      rects.push({ id, left: Number(left), top: Number(top), right: Number(right), bottom: Number(bottom) });
    }
    const self = rects.find((rect) => rect.id === from.id);
    if (!self) return null;
    const found = adjacentPane(self, rects, direction);
    return found ? { id: found.id, tab: from.tab } : null;
  }

  return {
    name: "tmux",
    wrapper: "tmux",
    passthroughAllowed: () => passthroughSetting(env) !== "off",
    passthroughConfigPath: () => configPath(env),
    allowPassthrough() {
      tmuxIn(env, ["set-option", "-g", "allow-passthrough", "on"]);
      return passthroughSetting(env) !== "off";
    },
    getCurrentPane: () => paneById(panes, env.TMUX_PANE),
    listPanes,
    neighbor,
    async sendText(pane, text) {
      if (text === "") return;
      await run("tmux", ["load-buffer", "-b", "pixel-send", "-"], text);
      await tmux(["paste-buffer", "-p", "-d", "-b", "pixel-send", "-t", pane]);
    },
    async pasteKey(pane) {
      await tmux(["send-keys", "-t", pane, "C-v"]);
    },
    async focusPane(pane) {
      const client = await userClient();
      if (client) {
        await tmux(["switch-client", "-c", client, "-t", pane]);
        return;
      }
      await tmux(["select-window", "-t", pane]);
      await tmux(["select-pane", "-t", pane]);
    },
    async split({ from, direction, command, size }) {
      const before = direction === "left" || direction === "up" ? ["-b"] : [];
      const length = size ? ["-l", `${Math.round(size * 100)}%`] : [];
      await tmux([
        "split-window",
        SPLIT_FLAG[direction],
        ...before,
        ...length,
        "-t",
        from.id,
        shellQuote(command),
      ]);
    },
  };
};

function tmuxIn(env: NodeJS.ProcessEnv, args: string[]): string | null {
  try {
    return execFileSync("tmux", args, { env, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function paneTarget(env: NodeJS.ProcessEnv): string[] {
  return env.TMUX_PANE ? ["-t", env.TMUX_PANE] : [];
}

function passthroughSetting(env: NodeJS.ProcessEnv): string | null {
  return tmuxIn(env, ["show-options", "-Apv", ...paneTarget(env), "allow-passthrough"]);
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function configPath(env: NodeJS.ProcessEnv): string {
  const loaded = tmuxIn(env, ["display-message", "-p", "#{config_files}"])?.split(",").find(isFile);
  if (loaded) return loaded;
  const home = env.HOME || os.homedir();
  const dotfile = path.join(home, ".tmux.conf");
  const xdg = path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "tmux", "tmux.conf");
  return [dotfile, xdg].find(isFile) ?? dotfile;
}
