import net from "node:net";
import os from "node:os";
import path from "node:path";

import { adjacentPane, bracketedPaste, PASTE_KEY } from "../shared";
import type { PaneRect } from "../shared";
import type { Detect, Direction, Pane, PaneDetails } from "../terminal";

interface LayoutNode {
  id: string;
  type: "block" | "row" | "column" | "stack";
  size?: { weight?: number };
  content?: { terminal?: string };
  children?: LayoutNode[];
}

interface HerdrTab {
  id: string;
  root: LayoutNode;
}

interface HerdrLayout {
  value: { spaces: { tabs: HerdrTab[] }[] } | null;
}

interface HerdrTerminal {
  address: string;
  pid: number | null;
  foreground?: { argv: string[] } | null;
}

interface Frame {
  channel: number;
  kind: number;
  payload: Buffer;
}

const REPLY_TIMEOUT_MS = 10_000;
const LAYOUT_UNITS = 10_000;

const FRAME_HEADER_BYTES = 9;
const DATA_FRAME = 0;
const CLOSE_FRAME = 2;
const AUTOMATIC_INPUT_FRAME = 6;

const SPLIT_DIRECTION: Record<Direction, "right" | "down"> = {
  right: "right",
  left: "right",
  down: "down",
  up: "down",
};

const SPLIT_CONTAINER = { right: "row", down: "column" } as const;

function weightOf(node: LayoutNode): number {
  return node.size?.weight ?? 1;
}

function blocks(node: LayoutNode): LayoutNode[] {
  return node.type === "block" ? [node] : (node.children ?? []).flatMap(blocks);
}

function parentOf(node: LayoutNode, id: string): LayoutNode | null {
  for (const child of node.children ?? []) {
    if (child.id === id) return node;
    const found = parentOf(child, id);
    if (found) return found;
  }
  return null;
}

function layoutRects(node: LayoutNode, x: number, y: number, w: number, h: number): PaneRect[] {
  if (node.type === "block") return [{ id: node.id, left: x, top: y, right: x + w - 1, bottom: y + h - 1 }];
  const children = node.children ?? [];
  if (node.type === "stack") return children.flatMap((child) => layoutRects(child, x, y, w, h));
  const total = children.reduce((sum, child) => sum + weightOf(child), 0);
  let before = 0;
  return children.flatMap((child) => {
    const start = before / total;
    before += weightOf(child);
    const end = before / total;
    if (node.type === "row") {
      const left = Math.round(w * start);
      return layoutRects(child, x + left, y, Math.round(w * end) - left, h);
    }
    const top = Math.round(h * start);
    return layoutRects(child, x, y + top, w, Math.round(h * end) - top);
  });
}

function connect(socketPath: string): net.Socket {
  const socket = net.connect(socketPath);
  socket.setTimeout(REPLY_TIMEOUT_MS, () => {
    // fixme: placeholder copy
    socket.destroy(new Error(`Herdr did not answer within ${REPLY_TIMEOUT_MS / 1000}s`));
  });
  return socket;
}

function askLine(socketPath: string, request: unknown): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("error", reject);
    // fixme: placeholder copy
    socket.on("close", () => reject(new Error("Herdr closed the connection without answering")));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      resolve(buffer.slice(0, end));
      socket.destroy();
    });
    socket.write(`${JSON.stringify(request)}\n`);
  });
}

function encodeFrame({ channel, kind, payload }: Frame): Buffer {
  const header = Buffer.alloc(FRAME_HEADER_BYTES);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}

function takeFrame(buffer: Buffer): { frame: Frame; rest: Buffer } | null {
  if (buffer.length < FRAME_HEADER_BYTES) return null;
  const end = FRAME_HEADER_BYTES + buffer.readUInt32LE(5);
  if (buffer.length < end) return null;
  return {
    frame: {
      channel: buffer.readUInt32LE(0),
      kind: buffer.readUInt8(4),
      payload: buffer.subarray(FRAME_HEADER_BYTES, end),
    },
    rest: buffer.subarray(end),
  };
}

function typeInto(socketPath: string, terminal: string, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let buffer: Buffer = Buffer.alloc(0);
    let framed = false;
    let attached: number | null = null;

    const receive = ({ channel, kind, payload }: Frame) => {
      if (attached === null && channel === 0 && kind === DATA_FRAME) {
        const reply = JSON.parse(payload.toString()) as { error?: { message: string }; result?: { channel: number } };
        if (!reply.result) {
          // fixme: placeholder copy
          socket.destroy(new Error(reply.error?.message ?? `Herdr could not attach to ${terminal}`));
          return;
        }
        attached = reply.result.channel;
        socket.write(encodeFrame({ channel: attached, kind: AUTOMATIC_INPUT_FRAME, payload: Buffer.from(text) }));
        socket.write(encodeFrame({ channel: attached, kind: CLOSE_FRAME, payload: Buffer.alloc(0) }));
      } else if (channel === attached && kind === CLOSE_FRAME) {
        resolve();
        socket.destroy();
      }
    };

    socket.on("error", reject);
    // fixme: placeholder copy
    socket.on("close", () => reject(new Error("Herdr closed the connection before the text was typed")));
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk as Buffer]);
      if (!framed) {
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        framed = true;
        buffer = buffer.subarray(end + 1);
        // A viewer that joins as resumed, with a size the terminal does not have, never resizes the terminal.
        const params = { terminal, cols: 1, rows: 1, resumed: true };
        const request = { jsonrpc: "2.0", id: 2, method: "terminal.attach", params };
        socket.write(encodeFrame({ channel: 0, kind: DATA_FRAME, payload: Buffer.from(JSON.stringify(request)) }));
      }
      for (let next = takeFrame(buffer); next; next = takeFrame(buffer)) {
        buffer = next.rest;
        receive(next.frame);
      }
    });
    socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { framed: true } })}\n`);
  });
}

// A terminal started from a Herdr pane inherits its variables, but sets its own TERM_PROGRAM or TERM.
function startedFromHerdr(env: NodeJS.ProcessEnv): boolean {
  return !/^(ghostty|herdr)$/.test(env.TERM_PROGRAM ?? "") || /^xterm-(ghostty|kitty)$/.test(env.TERM ?? "");
}

export const herdrApp: Detect = (env, run) => {
  const current = env.HC_TERMINAL_ID;
  const coreSocket = env.HC_TERMINAL_SOCKET;
  if (!current || !coreSocket || startedFromHerdr(env)) return null;

  const home = env.HOME ?? os.homedir();
  const appHome = env.HERDR_APP_HOME ?? path.join(env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "herdr-app");

  async function core<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const reply = JSON.parse(await askLine(coreSocket!, { jsonrpc: "2.0", id: 1, method, params })) as {
      error?: { message: string };
      result: T;
    };
    if (reply.error) throw new Error(reply.error.message);
    return reply.result;
  }

  async function app<T>(command: string, args: Record<string, unknown>): Promise<T> {
    const line = await askLine(path.join(appHome, "herdr-app.sock"), { do: command, args }).catch((error) => {
      if (error.code !== "ENOENT" && error.code !== "ECONNREFUSED") throw error;
      // fixme: placeholder copy
      throw new Error("no Herdr window is open on the computer this pane runs on");
    });
    const reply = JSON.parse(line) as T & { error?: string };
    if (reply.error) throw new Error(reply.error);
    return reply;
  }

  async function tabs(): Promise<HerdrTab[]> {
    const { value } = await core<HerdrLayout>("doc.get", { name: "herdr-app" });
    return (value?.spaces ?? []).flatMap((space) => space.tabs);
  }

  async function panes(): Promise<Pane[]> {
    return (await tabs()).flatMap((tab) =>
      blocks(tab.root).flatMap((block) => (block.content?.terminal ? [{ id: block.content.terminal, tab: tab.id }] : [])),
    );
  }

  async function blockOf(terminal: string): Promise<{ tab: HerdrTab; block: LayoutNode }> {
    for (const tab of await tabs()) {
      const block = blocks(tab.root).find((candidate) => candidate.content?.terminal === terminal);
      if (block) return { tab, block };
    }
    // fixme: placeholder copy
    throw new Error(`${terminal} is not in a Herdr tab`);
  }

  async function ttys(pids: number[]): Promise<Map<number, string>> {
    const found = new Map<number, string>();
    if (pids.length === 0) return found;
    const listing = await run("ps", ["-o", "pid=,tty=", "-p", pids.join(",")]).catch(() => "");
    for (const line of listing.split("\n")) {
      const [pid, tty] = line.trim().split(/\s+/);
      if (pid && tty && !tty.startsWith("?")) found.set(Number(pid), `/dev/${tty}`);
    }
    return found;
  }

  async function listPanes(): Promise<PaneDetails[]> {
    const [shown, { terminals }] = await Promise.all([
      panes(),
      core<{ terminals: HerdrTerminal[] }>("terminal.list", {}),
    ]);
    const byAddress = new Map(terminals.map((terminal) => [terminal.address, terminal]));
    const ttyOf = await ttys(shown.flatMap((pane) => byAddress.get(pane.id)?.pid ?? []));
    return shown.map((pane) => {
      const terminal = byAddress.get(pane.id);
      return {
        ...pane,
        tty: (terminal?.pid && ttyOf.get(terminal.pid)) || null,
        command: terminal?.foreground?.argv.join(" ") || null,
      };
    });
  }

  return {
    name: "herdr-app",
    getCurrentPane: async () => (await panes()).find((pane) => pane.id === current) ?? null,
    listPanes,
    async neighbor(from, direction) {
      const { tab, block } = await blockOf(from.id);
      const rects = layoutRects(tab.root, 0, 0, LAYOUT_UNITS, LAYOUT_UNITS);
      const found = adjacentPane(rects.find((rect) => rect.id === block.id)!, rects, direction);
      const terminal = found && blocks(tab.root).find((candidate) => candidate.id === found.id)?.content?.terminal;
      return terminal ? { id: terminal, tab: tab.id } : null;
    },
    async sendText(pane, text) {
      if (text === "") return;
      await typeInto(coreSocket, pane, bracketedPaste(text));
    },
    async pasteKey(pane) {
      await typeInto(coreSocket, pane, PASTE_KEY);
    },
    async focusPane(pane) {
      await app("pane.focus", { terminal: pane });
    },
    async split({ from, direction, command, size }) {
      const { tab, block } = await blockOf(from.id);
      const native = SPLIT_DIRECTION[direction];
      const created = await app<{ pane: string }>("pane.split", { pane: block.id, direction: native, argv: command });
      if (direction === "left" || direction === "up") {
        await app("pane.swap", { pane: created.pane, target: block.id });
      }
      if (!size) return;
      const parent = parentOf(tab.root, block.id);
      // A split along the pane's own row or column divides that pane's share. Any other split puts both panes in a new container.
      const share = parent?.type === SPLIT_CONTAINER[native] ? weightOf(block) : 1;
      await app("layout.resize", { id: created.pane, weight: share * size });
      await app("layout.resize", { id: block.id, weight: share * (1 - size) });
    },
  };
};
