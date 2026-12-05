import fs from "node:fs";
import net from "node:net";

const SETTLED_MS = 500;

export function screenSocketPath() {
  return `${fs.mkdtempSync("/tmp/px-")}/screen.sock`;
}

export class Screen {
  #path;
  #latest = { text: "", nodes: [] };
  #socket = null;
  #listeners = new Set();

  constructor(path) {
    this.#path = path;
  }

  get latest() {
    return this.#latest;
  }

  #connect() {
    if (this.#socket) return;
    const socket = net.connect(this.#path);
    this.#socket = socket;
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        this.#latest = JSON.parse(line);
        for (const listener of this.#listeners) listener();
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      if (this.#socket === socket) this.#socket = null;
    });
  }

  until(check, what, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + timeout;
      const attempt = () => {
        const found = check(this.#latest);
        if (found) {
          this.#listeners.delete(attempt);
          clearInterval(retry);
          resolve(found);
        } else if (Date.now() > deadline) {
          this.#listeners.delete(attempt);
          clearInterval(retry);
          // fixme: placeholder copy
          reject(new Error(`expected the app to draw ${what} within ${timeout}ms\n\ndrawn:\n${this.#latest.text || "(nothing)"}`));
        }
      };
      const retry = setInterval(() => {
        this.#connect();
        attempt();
      }, 100);
      this.#listeners.add(attempt);
      this.#connect();
      attempt();
    });
  }

  waitForText(wanted, timeout) {
    const matches = (text) => (typeof wanted === "string" ? text.includes(wanted) : wanted.test(text));
    return this.until((drawn) => matches(drawn.text) && drawn, JSON.stringify(String(wanted)), timeout);
  }

  waitForGone(wanted, timeout) {
    const matches = (text) => (typeof wanted === "string" ? text.includes(wanted) : wanted.test(text));
    return this.until((drawn) => !matches(drawn.text) && drawn, `no ${JSON.stringify(String(wanted))}`, timeout);
  }

  node(wanted, timeout) {
    const matches = (text) => (typeof wanted === "string" ? text === wanted : wanted.test(text));
    return this.until((drawn) => drawn.nodes.find((node) => matches(node.text)), `${JSON.stringify(String(wanted))} as a node`, timeout);
  }

  settledNode(wanted, timeout) {
    const matches = (text) => (typeof wanted === "string" ? text === wanted : wanted.test(text));
    let place = null;
    let since = 0;
    return this.until((drawn) => {
      const node = drawn.nodes.find((candidate) => matches(candidate.text));
      const now = Date.now();
      const at = node && `${node.x},${node.y},${node.w},${node.h}`;
      if (at !== place) {
        place = at;
        since = now;
      }
      return node && now - since >= SETTLED_MS && node;
    }, `${JSON.stringify(String(wanted))} as a node that stopped moving`, timeout);
  }

  nodeGone(wanted, timeout) {
    const matches = (text) => (typeof wanted === "string" ? text === wanted : wanted.test(text));
    return this.until((drawn) => !drawn.nodes.some((node) => matches(node.text)) && drawn, `no ${JSON.stringify(String(wanted))} node`, timeout);
  }

  close() {
    this.#socket?.destroy();
    this.#socket = null;
  }
}
