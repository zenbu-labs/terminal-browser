import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { app } from "electron";
import type { ResumeLauncher } from "@zenbu-labs/pixel";

// why is this defined in pixel store?
import { DAEMON_SOCKET, ensureSocketsDir, isLaunchToken } from "shared";
import { stopAgentBrowser, stopAllAgentBrowsers } from "./agent-browser";
import { createSession } from "./session/session";
import { claimLaunch } from "./session/pane-launch";
import { pruneSessions } from "./session/resume";
import type { HeadlessOptions, SessionHandle, ViewContext } from "./session/session";
import { servePages } from "./pages/scheme";
import { installPages } from "./pages/install";
import { startExtensions } from "./extensions";
import { extensionCommand } from "./extensions/remote";
import type { ExtensionCommand } from "./extensions/remote";
import { openPaneExtensions, removeOldPanes } from "./extensions/pane";
import type { PaneExtensions } from "./extensions/pane";
import { CdpAccess } from "./cdp/access";
import type { CdpListener } from "./cdp/server";
import type { CdpTransport } from "./cdp/pipe";

// what
const IDLE_EXIT_MS = 15_000;
const PANE_REMOVAL_LIMIT_MS = 1_500;
const LOAD_EXTENSION = "--load-extension=";
const NO_SANDBOX = "--no-sandbox";
// fixme: placeholder copy
const OPEN_WITHOUT_SANDBOX = "another browser is open without the sandbox. Close it first, or pass --no-sandbox to open this one without the sandbox too";
const WITHOUT_SANDBOX = app.commandLine.hasSwitch("no-sandbox");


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

export function buildStamp(): string {
  try {
    const built = Math.floor(fs.statSync(path.join(__dirname, "main.js")).mtimeMs);
    const overrides = Object.keys(process.env).filter((key) => key.startsWith("PIXEL_")).sort().map((key) => `${key}=${process.env[key]}`);
    return [built, fs.realpathSync(process.execPath), ...overrides, ...(WITHOUT_SANDBOX ? [NO_SANDBOX] : [])].join(" ");
  } catch {
    return "unknown";
  }
}

export async function runDaemon(openCdpPipe: (() => CdpTransport) | null): Promise<void> {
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
  removeOldPanes();
  const cdp = openCdpPipe
    ? new CdpAccess(openCdpPipe(), () => [...sessions.values()].map((open) => open.activeTargetId()).filter((id): id is string => id !== null))
    : null;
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

  const server = net.createServer((connection) => {
    let key: string | null = null;
    let session: SessionHandle | null = null;
    let viewed: SessionHandle | null = null;
    let gone = false;
    let debugPort: Promise<CdpListener> | null = null;
    const refuse = (error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
    const reply = (value: unknown) => {
      try {
        connection.write(`${JSON.stringify(value)}\n`);
      } catch {}
    };

    const open = async (message: Omit<OpenRequest, "cmd">, headless: HeadlessOptions | null) => {
      const directories = (message.argv ?? []).flatMap((arg) => (arg.startsWith(LOAD_EXTENSION) ? [arg.slice(LOAD_EXTENSION.length)] : []));
      let paneExtensions: PaneExtensions | null = null;
      const endPane = () => {
        const pane = paneExtensions;
        if (pane) void pane.dispose().finally(() => panes.delete(pane));
      };
      const sessionKey = `${process.pid}-${++seq}`;
      const { OSC7577_TOKEN: resumeToken, ...env } = message.env ?? {};
      try {
        if (directories.length > 0) {
          paneExtensions = await openPaneExtensions(directories);
          panes.add(paneExtensions);
        }
        if (gone && !headless) throw new Error("the terminal closed");
        session = createSession({
          tty: message.tty ?? undefined,
          headless,
          paneExtensions,
          key: sessionKey,
          argv: message.argv ?? [],
          env,
          cwd: message.cwd ?? process.cwd(),
          launcher: message.launcher ?? null,
          resumeToken,
          onClose: (code) => {
            forget(sessionKey);
            endPane();
            reply({ event: "closed", code });
            connection.end();
            scheduleIdleExit();
          },
        });
      } catch (error) {
        endPane();
        reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
        connection.end();
        scheduleIdleExit();
        return;
      }
      sessions.set(sessionKey, session);
      const reported = () => reply({ ok: true, session: sessionKey, pid: process.pid });
      if (headless) void session.ready.then(reported);
      else {
        key = sessionKey;
        reported();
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
          if (message.build && message.build !== build) {
            reply({ ok: false, error: "stale" });
            connection.end();
            if (sessions.size === 0) app.exit(0);
            return;
          }
          if (WITHOUT_SANDBOX && !message.argv?.includes(NO_SANDBOX)) {
            reply({ ok: false, error: OPEN_WITHOUT_SANDBOX });
            connection.end();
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
              reply({ event: "closed", code });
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
        } else if (message.cmd === "cdp") {
          if (!cdp) refuse("this browser was started without debugging support");
          else void cdp.privateUrl().then((url) => reply({ ok: true, url }), refuse);
        } else if (message.cmd === "cdp-port" && !debugPort) {
          const { port } = message as unknown as { port?: unknown };
          if (!cdp || typeof port !== "number") {
            refuse("could not open a debugging port");
            continue;
          }
          debugPort = cdp.openPort(port);
          debugPort.then(({ url }) => reply({ ok: true, url }), refuse);
        } else if (message.cmd === "claim-launch") {
          const { token } = message as unknown as { token?: unknown };
          const argv = isLaunchToken(token) ? claimLaunch(token) : null;
          reply(argv ? { ok: true, argv: WITHOUT_SANDBOX ? [...argv, NO_SANDBOX] : argv } : { ok: false, error: "unknown launch" });
          connection.end();
        } else if (message.cmd === "check-sandbox") {
          reply(WITHOUT_SANDBOX && sessions.size > 0 ? { ok: false, error: OPEN_WITHOUT_SANDBOX } : { ok: true });
          connection.end();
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
      debugPort?.then((listener) => listener.close(), () => {});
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
  server.listen(DAEMON_SOCKET);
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
