import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { app } from "electron";
import type { ResumeLauncher } from "@zenbu-labs/pixel";

// why is this defined in pixel store?
import { DAEMON_SOCKET, daemonStartLock, ensureSocketsDir, installedVersion, isLaunchToken } from "shared";
import { stopAgentBrowser, stopAllAgentBrowsers } from "./agent-browser";
import { createSession } from "./session/session";
import { claimLaunch } from "./session/pane-launch";
import { takeHandovers, writeHandovers } from "./session/handover";
import type { Handover, Reopened } from "./session/handover";
import { pruneSessions } from "./session/resume";
import type { HeadlessOptions, SessionHandle, Updates, ViewContext } from "./session/session";
import { handOverTunnels } from "./session/tunnels";
import { Updater } from "./updater";
import { servePages } from "./pages/scheme";
import { installPages } from "./pages/install";
import { startExtensions } from "./extensions";
import { extensionCommand } from "./extensions/remote";
import type { ExtensionCommand } from "./extensions/remote";
import { openPaneExtensions, removeOldPanes } from "./extensions/pane";
import type { PaneExtensions } from "./extensions/pane";

// what
const IDLE_EXIT_MS = 15_000;
const PANE_REMOVAL_LIMIT_MS = 1_500;
const LOAD_EXTENSION = "--load-extension=";
const START_LOCK_LIMIT_MS = 5_000;
const RESTORE = "--restore=";


interface OpenRequest {
  cmd: "open";
  tty: string | null;
  headless?: HeadlessOptions;
  argv?: string[];
  env?: Record<string, string | undefined>;
  cwd?: string;
  launcher?: ResumeLauncher;
  build?: string;
}

function restoreId(message: Pick<OpenRequest, "argv">): string {
  return message.argv?.find((arg) => arg.startsWith(RESTORE))?.slice(RESTORE.length) ?? "";
}

export function buildStamp(): string {
  try {
    const built = Math.floor(fs.statSync(path.join(__dirname, "main.js")).mtimeMs);
    const overrides = Object.keys(process.env).filter((key) => key.startsWith("PIXEL_")).sort().map((key) => `${key}=${process.env[key]}`);
    return [built, fs.realpathSync(process.execPath), ...overrides].join(" ");
  } catch {
    return "unknown";
  }
}

export async function runDaemon(cdpPort: number | null): Promise<void> {
  if (await socketAlive()) {
    process.stderr.write("terminal-browser daemon already running\n");
    app.exit(3);
    return;
  }
  ensureSocketsDir();
  fs.rmSync(DAEMON_SOCKET, { force: true });
  await stopAllAgentBrowsers();

  const build = buildStamp();
  const sessions = new Map<string, SessionHandle>();
  const panes = new Set<PaneExtensions>();
  const handovers = takeHandovers();
  removeOldPanes(new Set(handovers.map((handover) => handover.partition)));
  installPages(startExtensions());
  servePages(() => {
    const all = [...sessions.values()];
    const shown = all.filter((open) => open.showsStartPage());
    const chosen = shown[shown.length - 1] ?? all[all.length - 1];
    return chosen?.pageContext() ?? { cwd: process.cwd(), theme: null };
  });
  let seq = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleIdleExit = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (sessions.size > 0) return;
      pruneSessions();
      app.exit(0);
    }, IDLE_EXIT_MS);
  };
  scheduleIdleExit();

  const updater = new Updater();
  const handedOver = new Map<string, Handover>();
  const reloadArgs = new Map<string, string[]>();
  const startLock = daemonStartLock();
  let reloading = false;

  const updates: Updates = {
    get state() {
      return updater.state;
    },
    subscribe: (listener) => updater.subscribe(listener),
    openBrowsers: () => sessions.size,
    reload: () => void reload(),
  };

  const ended = (sessionKey: string, command: "open" | "attach", code: number) =>
    reloading
      ? { event: "reload", pid: process.pid, args: command === "attach" ? ["attach", sessionKey] : ["open", ...(reloadArgs.get(sessionKey) ?? [])] }
      : { event: "closed", code };

  const reload = async () => {
    if (reloading) return;
    reloading = true;
    const deadline = Date.now() + START_LOCK_LIMIT_MS;
    while (!startLock.take() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    server.close();
    fs.rmSync(DAEMON_SOCKET, { force: true });
    await stopAllAgentBrowsers();
    await Promise.all([...panes].map((pane) => pane.handOver()));
    const leaving = [...sessions.values()].map((open) => open.handOver());
    for (const { key, argv } of leaving) reloadArgs.set(key, argv);
    writeHandovers(leaving);
    handOverTunnels(leaving.flatMap((handover) => handover.headless?.tunnel ?? []));
    stopEverything(0);
  };

  const forget = (sessionKey: string) => {
    sessions.delete(sessionKey);
    void stopAgentBrowser(sessionKey);
  };

  const exitAfterAgents = (code: number, delay: number) => {
    if (sessions.size === 0) pruneSessions();
    void stopAllAgentBrowsers().finally(() =>
      setTimeout(() => {
        for (const open of sessions.values()) open.appWillExit();
        const removed = Promise.allSettled([...panes].map((pane) => pane.dispose()));
        void Promise.race([removed, new Promise((resolve) => setTimeout(resolve, PANE_REMOVAL_LIMIT_MS))]).finally(() => app.exit(code));
      }, delay),
    );
  };

  const stopEverything = (code: number) => {
    for (const open of [...sessions.values()]) {
      try {
        open.close(0, { terminalClosed: true });
      } catch {}
    }
    sessions.clear();
    exitAfterAgents(code, 200);
  };
  process.on("SIGINT", () => stopEverything(130));
  process.on("SIGTERM", () => stopEverything(143));

  const startSession = async (
    message: Omit<OpenRequest, "cmd">,
    headless: HeadlessOptions | null,
    reopened: Reopened | null,
    pane: { gone(): boolean; closed(key: string, code: number): void },
  ): Promise<{ key: string; session: SessionHandle }> => {
    const directories = (message.argv ?? []).flatMap((arg) => (arg.startsWith(LOAD_EXTENSION) ? [arg.slice(LOAD_EXTENSION.length)] : []));
    let paneExtensions: PaneExtensions | null = null;
    const endPane = () => {
      const extensions = paneExtensions;
      if (extensions) void extensions.dispose().finally(() => panes.delete(extensions));
    };
    const key = reopened?.key ?? `${process.pid}-${++seq}`;
    const { OSC7577_TOKEN: resumeToken, ...env } = message.env ?? {};
    try {
      if (directories.length > 0) {
        paneExtensions = await openPaneExtensions(directories, reopened?.partition ?? null);
        panes.add(paneExtensions);
      }
      if (reloading) throw new Error("stale");
      if (pane.gone() && !headless) throw new Error("the terminal closed");
      const session = createSession({
        tty: message.tty ?? undefined,
        headless,
        paneExtensions,
        key,
        argv: message.argv ?? [],
        env,
        cwd: message.cwd ?? process.cwd(),
        cdpPort,
        launcher: message.launcher ?? null,
        resumeToken,
        reopened,
        updates,
        onClose: (code) => {
          forget(key);
          endPane();
          pane.closed(key, code);
          scheduleIdleExit();
        },
      });
      sessions.set(key, session);
      return { key, session };
    } catch (error) {
      endPane();
      throw error;
    }
  };

  const reopen = async (handover: Handover) => {
    if (!handover.headless) {
      handedOver.set(handover.restore, handover);
      return;
    }
    try {
      const { session } = await startSession({ tty: null, argv: handover.argv, env: handover.env, cwd: handover.cwd }, handover.headless, handover, { gone: () => false, closed: () => {} });
      await session.ready;
    } catch (error) {
      // fixme: placeholder copy
      process.stderr.write(`terminal-browser: could not reopen browser ${handover.key}: ${error}\n`);
    }
  };

  const server = net.createServer((connection) => {
    let key: string | null = null;
    let session: SessionHandle | null = null;
    let viewed: SessionHandle | null = null;
    let gone = false;
    const reply = (value: unknown) => {
      try {
        connection.write(`${JSON.stringify(value)}\n`);
      } catch {}
    };

    const open = async (message: Omit<OpenRequest, "cmd">, headless: HeadlessOptions | null) => {
      const restore = restoreId(message);
      const reopened = handedOver.get(restore) ?? null;
      handedOver.delete(restore);
      try {
        const started = await startSession(message, headless, reopened, {
          gone: () => gone,
          closed: (sessionKey, code) => {
            reply(ended(sessionKey, "open", code));
            connection.end();
          },
        });
        session = started.session;
        const reported = () => reply({ ok: true, session: started.key, pid: process.pid });
        if (headless) void session.ready.then(reported);
        else {
          key = started.key;
          reported();
        }
      } catch (error) {
        reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
        connection.end();
        scheduleIdleExit();
      }
    };

    let buffer = "";
    connection.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        let message: Omit<OpenRequest, "cmd"> & { cmd: string; key?: string; terminalClosed?: boolean };
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.cmd === "open" && !session) {
          if (reloading) {
            reply({ ok: false, error: "stale" });
            connection.end();
            return;
          }
          if (message.build && message.build !== build && !handedOver.has(restoreId(message))) {
            reply({ ok: false, error: "stale" });
            connection.end();
            if (sessions.size === 0 && handedOver.size === 0) app.exit(0);
            return;
          }
          const headless = message.headless ?? null;
          if (!message.tty && !headless) {
            reply({ ok: false, error: "no tty" });
            connection.end();
            return;
          }
          if (idleTimer) clearTimeout(idleTimer);
          void open(message, headless);
        } else if (message.cmd === "attach" && !session && !viewed) {
          const target = sessions.get(message.key ?? "");
          let refusal = target ? null : `no browser ${message.key}`;
          if (target && !target.headless) refusal = `${message.key} is already opened`;
          else if (target?.attached) refusal = `${message.key} is already attached in another pane`;
          if (!message.tty) refusal ??= "attach needs a terminal";
          if (!target || refusal) {
            reply({ ok: false, error: refusal });
            connection.end();
            return;
          }
          const { OSC7577_TOKEN: _token, ...env } = message.env ?? {};
          const view: ViewContext = {
            tty: message.tty ?? undefined,
            env,
            cwd: message.cwd ?? process.cwd(),
            launcher: null,
            resumeToken: undefined,
            onClose: (code) => {
              viewed = null;
              reply(ended(message.key!, "attach", code));
              connection.end();
            },
          };
          try {
            target.attach(view);
          } catch (error) {
            reply({ ok: false, error: String(error) });
            connection.end();
            return;
          }
          viewed = target;
          reply({ ok: true, session: message.key, pid: process.pid });
        } else if (message.cmd === "resize") {
          (session ?? viewed)?.nudgeResize();
        } else if (message.cmd === "close") {
          viewed?.detach();
          session?.close(0, { terminalClosed: message.terminalClosed === true });
        } else if (message.cmd === "extensions") {
          void extensionCommand(message as unknown as ExtensionCommand).then(
            (data) => reply({ ok: true, data }),
            (error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : String(error) }),
          );
        } else if (message.cmd === "claim-launch") {
          const { token } = message as unknown as { token?: unknown };
          const argv = isLaunchToken(token) ? claimLaunch(token) : null;
          reply(argv ? { ok: true, argv } : { ok: false, error: "unknown launch" });
          connection.end();
        } else if (message.cmd === "version") {
          reply({ ok: true, version: installedVersion() });
          connection.end();
        } else if (message.cmd === "reload") {
          reply({ ok: true, sessions: sessions.size, pid: process.pid });
          connection.end();
          void reload();
        } else if (message.cmd === "shutdown") {
          reply({ ok: true, sessions: sessions.size });
          connection.end();
          exitAfterAgents(0, 50);
        }
      }
    });
    connection.on("error", () => {});
    connection.on("close", () => {
      gone = true;
      viewed?.detach();
      if (key && sessions.has(key)) {
        const orphan = sessions.get(key)!;
        forget(key);
        orphan.close(0, { terminalClosed: true });
        scheduleIdleExit();
      }
    });
  });
  server.on("error", (error) => {
    process.stderr.write(`terminal-browser daemon socket error: ${error}\n`);
    app.exit(1);
  });
  await Promise.all(handovers.map(reopen));
  server.listen(DAEMON_SOCKET);
  updater.start();
}

function socketAlive(): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(DAEMON_SOCKET);
    probe.once("connect", () => {
      probe.end();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}
