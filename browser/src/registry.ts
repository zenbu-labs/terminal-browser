import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { removeInstance, upsertInstance } from "shared";
import type { InstanceRow } from "shared";

import type { WebViewState } from "@zenbu-labs/pixel";
import { INSTANCES_DIR, ensureSocketsDir } from "shared";
import { BROWSING_DATA_KINDS, isBrowsingDataKind } from "./session/browsing-data";
import type { BrowsingDataKind } from "./session/browsing-data";

export interface Where {
  terminal: string | null;
  tab: string | null;
  pane: string | null;
  headless: boolean;
  attached: boolean;
}

export interface ControlHost {
  key: string;
  tty(): string | null;
  where(): Promise<Where>;
  splitDir: InstanceRow["splitDir"];
  parentTty: string | null;
  state(): WebViewState;
  openTab(url?: string, cwd?: string, key?: string): number;
  activateTab(id: number): boolean;
  closeTab(id: number): boolean;
  agentTouch(id: number): boolean;
  agentRelease(): void;
  tabs(): unknown;
  targets(): Promise<unknown>;
  viewport(): { width: number; height: number } | null;
  clearBrowsingData(kinds: BrowsingDataKind[]): Promise<void>;
  used(): void;
  close(): void;
}

interface ControlRequest {
  id?: string;
  cmd: string;
  url?: string;
  cwd?: string;
  key?: string;
  tab?: number;
  kinds?: unknown;
}

const READS = new Set(["state", "where", "targets"]);

export class Registry {
  private readonly host: ControlHost;
  readonly socketPath: string;
  private readonly startedAt = Date.now();
  private cdpPort: number | null = null;
  private server: net.Server | null = null;
  private disposed = false;
  private listed = true;

  constructor(host: ControlHost) {
    this.host = host;
    this.socketPath = path.join(INSTANCES_DIR, `${host.key}.sock`);
    ensureSocketsDir();
    fs.mkdirSync(INSTANCES_DIR, { recursive: true });
    fs.rmSync(this.socketPath, { force: true });
    this.server = net.createServer((connection) => this.serve(connection));
    this.server.on("error", () => {});
    this.server.listen(this.socketPath);
    this.write();
  }

  setCdpPort(port: number | null) {
    this.cdpPort = port;
    this.write();
  }

  update() {
    this.write();
  }

  record(): InstanceRow {
    return {
      ...this.host.state(),
      tabs: this.host.tabs(),
      viewport: this.host.viewport(),
      pid: process.pid,
      key: this.host.key,
      tty: this.host.tty(),
      splitDir: this.host.splitDir,
      parentTty: this.host.parentTty,
      socket: this.socketPath,
      cdpPort: this.cdpPort,
      startedAt: this.startedAt,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.server?.close();
    this.server = null;
    void this.unlist();
    fs.rmSync(this.socketPath, { force: true });
  }

  private async unlist() {
    if (!this.listed) return;
    this.listed = false;
    await removeInstance(this.host.key).catch(() => {});
  }

  private write() {
    if (!this.listed) return;
    void upsertInstance(this.record()).catch(() => {});
  }

  private serve(connection: net.Socket) {
    let buffer = "";
    connection.setEncoding("utf8");
    connection.on("error", () => {});
    connection.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (line.trim()) void this.dispatch(line, connection);
      }
    });
  }

  private async dispatch(line: string, connection: net.Socket) {
    let id: string | null = null;
    try {
      const request = JSON.parse(line) as ControlRequest;
      id = typeof request.id === "string" && request.id.length > 0 ? request.id : null;
      if (id === null) throw new Error("request id required");
      const data = await this.handle(request);
      connection.end(`${JSON.stringify({ id, ok: true, data })}\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        connection.end(`${JSON.stringify({ id, ok: false, error: message })}\n`);
      } catch {}
    }
  }

  private async handle(request: ControlRequest): Promise<unknown> {
    if (!READS.has(request.cmd)) this.host.used();
    switch (request.cmd) {
      case "state":
        return this.record();
      case "where":
        return this.host.where();
      case "open-tab": {
        const id = this.host.openTab(request.url, request.cwd, request.key);
        return { ...this.record(), openedTab: id, tabs: await this.host.targets() };
      }
      case "targets":
        return { ...this.record(), tabs: await this.host.targets() };
        // dont love this name
      case "activate-tab": {
        if (request.tab === undefined) throw new Error("activate-tab needs a tab id");
        if (!this.host.activateTab(request.tab)) throw new Error(`no tab ${request.tab}`);
        return { ...this.record(), tabs: await this.host.targets() };
      }
      case "close-tab": {
        if (request.tab === undefined) throw new Error("close-tab needs a tab id");
        if (!this.host.closeTab(request.tab)) throw new Error(`no tab ${request.tab}`);
        return { ...this.record(), tabs: await this.host.targets() };
      }
      case "agent-touch": {
        if (request.tab === undefined) throw new Error("agent-touch needs a tab id");
        if (!this.host.agentTouch(request.tab)) throw new Error(`no tab ${request.tab}`);
        return this.record();
      }
      case "agent-release": {
        this.host.agentRelease();
        return { ...this.record(), tabs: await this.host.targets() };
      }
      case "close":
        await this.unlist();
        setImmediate(() => this.host.close());
        return { closed: this.host.key };
      case "clear-browsing-data": {
        const kinds = request.kinds ?? BROWSING_DATA_KINDS;
        if (!Array.isArray(kinds) || kinds.length === 0 || !kinds.every(isBrowsingDataKind)) {
          throw new Error(`clear-browsing-data kinds must be some of: ${BROWSING_DATA_KINDS.join(", ")}`);
        }
        await this.host.clearBrowsingData(kinds);
        return { cleared: kinds };
      }
      default:
        throw new Error(`unknown command: ${request.cmd}`);
    }
  }
}
