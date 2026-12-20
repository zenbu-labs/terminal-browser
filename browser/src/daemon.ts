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
import type { SessionHandle } from "./session/session";
import { servePages } from "./pages/scheme";
import { installPages } from "./pages/install";
import { startExtensions } from "./extensions";
import { extensionCommand } from "./extensions/remote";
import type { ExtensionCommand } from "./extensions/remote";

// what
const IDLE_EXIT_MS = 15_000;


interface OpenRequest {
  cmd: "open";
  tty: string;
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
    void stopAllAgentBrowsers().finally(() => setTimeout(() => app.exit(code), delay));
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
    const reply = (value: unknown) => {
      try {
        connection.write(`${JSON.stringify(value)}\n`);
      } catch {}
    };

    let buffer = "";
    connection.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        let message: Omit<OpenRequest, "cmd"> & { cmd: string; terminalClosed?: boolean };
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
          if (!message.tty) {
            reply({ ok: false, error: "no tty" });
            connection.end();
            return;
          }
          if (idleTimer) clearTimeout(idleTimer);
          key = `${process.pid}-${++seq}`;
          const sessionKey = key;
          const { OSC7577_TOKEN: resumeToken, ...env } = message.env ?? {};
          try {
            session = createSession({
              tty: message.tty,
              key: sessionKey,
              argv: message.argv ?? [],
              env,
              cwd: message.cwd ?? process.cwd(),
              cdpPort,
              launcher: message.launcher ?? null,
              resumeToken,
              onClose: (code) => {
                forget(sessionKey);
                reply({ event: "closed", code });
                connection.end();
                scheduleIdleExit();
              },
            });
          } catch (error) {
            reply({ ok: false, error: String(error) });
            connection.end();
            scheduleIdleExit();
            return;
          }
          sessions.set(sessionKey, session);
          reply({ ok: true, session: sessionKey, pid: process.pid });
        } else if (message.cmd === "resize") {
          session?.nudgeResize();
        } else if (message.cmd === "close") {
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
        } else if (message.cmd === "shutdown") {
          reply({ ok: true, sessions: sessions.size });
          connection.end();
          exitAfterAgents(0, 50);
        }
      }
    });
    connection.on("error", () => {});
    connection.on("close", () => {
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
