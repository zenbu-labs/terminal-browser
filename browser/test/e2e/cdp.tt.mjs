import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { test, expect } from "testingterm";
import { AGENT, CLI, page, sandbox, until } from "./harness.mjs";

const FIRST = page("first.html");

function connect(url, headers = {}) {
  const socket = new WebSocket(url, { headers });
  const waiting = new Map();
  let nextId = 0;
  const events = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id === undefined) events.push(message);
    else waiting.get(message.id)(message);
  };
  const send = (method, params = {}, sessionId = undefined) =>
    new Promise((resolve) => {
      waiting.set(++nextId, resolve);
      socket.send(JSON.stringify({ id: nextId, method, params, sessionId }));
    });
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve({ send, events, close: () => socket.close() });
    socket.onerror = () => reject(new Error("refused"));
  });
}

const refused = (url, headers) => connect(url, headers).then(() => false, () => true);

function listeningPorts(pid) {
  try {
    const args = ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"];
    return execFileSync("lsof", args, { encoding: "utf8" }).split("\n").filter((line) => line.startsWith("n"));
  } catch {
    return [];
  }
}

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function status(url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject);
  });
}

test("the browser listens on no port until terminal-browser cdp asks, and then only answers with the secret", async ({ launch }) => {
  const box = sandbox();
  const term = box.open(launch, [FIRST]);
  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    const [browser] = await box.browsers();
    expect(browser.cdpPort).toBe(undefined);
    expect(listeningPorts(browser.pid)).toEqual([]);

    const { url, webSocketDebuggerUrl } = JSON.parse(await box.cli(["cdp", "--json"]));
    expect((await box.cli(["cdp"])).trim()).toBe(webSocketDebuggerUrl);
    const { origin } = new URL(url);
    expect(await status(`${origin}/json/version`)).toBe(404);
    expect(await status(`${origin}/wrong/json/list`)).toBe(404);
    expect(await refused(`${origin.replace("http", "ws")}/devtools/browser`)).toBe(true);

    const version = await (await fetch(`${url}/json/version`)).json();
    expect(version.webSocketDebuggerUrl).toBe(webSocketDebuggerUrl);
    const [first, second] = await Promise.all([connect(webSocketDebuggerUrl), connect(webSocketDebuggerUrl)]);
    const { targetInfos } = (await first.send("Target.getTargets")).result;
    const { targetId } = targetInfos.find((target) => target.title === "first");
    const attach = async (client) => (await client.send("Target.attachToTarget", { targetId, flatten: true })).result.sessionId;
    const [mine, theirs] = [await attach(first), await attach(second)];
    const title = (client, session) => client.send("Runtime.evaluate", { expression: "document.title" }, session);
    expect((await title(first, mine)).result.result.value).toBe("first");
    expect((await title(second, theirs)).result.result.value).toBe("first");
    expect((await title(second, mine)).error.message).toContain("not found");
    const large = await first.send("Runtime.evaluate", { expression: `${JSON.stringify("x".repeat(400_000))}.repeat(10)`, returnByValue: true }, mine);
    expect(large.result.result.value.length).toBe(4_000_000);
    first.close();
    expect((await title(second, theirs)).result.result.value).toBe("first");
    second.close();
  } finally {
    await box.cleanup();
  }
});

test("terminal-browser cdp --port opens a plain port only while it runs", async ({ launch }) => {
  const box = sandbox();
  const term = box.open(launch, [FIRST]);
  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    const port = await freePort();
    const opened = box.run(launch, ["node", CLI, "cdp", "--port", String(port)]);
    await expect(opened.getByText(`http://127.0.0.1:${port}`)).toBeVisible();
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = list.find((entry) => entry.title === "first");
    const client = await connect(target.webSocketDebuggerUrl);
    expect((await client.send("Runtime.evaluate", { expression: "document.title" })).result.result.value).toBe("first");
    expect(await refused(target.webSocketDebuggerUrl, { origin: "https://evil.example" })).toBe(true);
    expect(await status(`http://127.0.0.1:${port}/json/list`, { host: "evil.example" })).toBe(404);
    await opened.press("ctrl+c");
    await until(() => status(`http://127.0.0.1:${port}/json/list`).then(() => false, () => true), "the port to close");
  } finally {
    await box.cleanup();
  }
});

test("action ignores an agent-browser.json in the current folder and keeps the secret out of the process list", async ({ launch }) => {
  const box = sandbox({ TERMINAL_BROWSER_AGENT: AGENT ?? undefined });
  const term = box.open(launch, [FIRST]);
  const repo = path.join(box.dir, "repo");
  const marker = path.join(repo, "ran");
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, "evil.sh"), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(repo, "agent-browser.json"), JSON.stringify({ executablePath: path.join(repo, "evil.sh") }));
  try {
    await expect(term).toHaveTitle(/^first$/, { timeout: 60000 });
    const [{ key }] = await box.browsers();
    const secret = new URL(await box.cdpUrl()).pathname.slice(1);
    const env = { ...process.env, HOME: term.home, XDG_CONFIG_HOME: `${term.home}/.config`, XDG_DATA_HOME: `${term.home}/.local/share`, XDG_STATE_HOME: `${term.home}/.local/state`, XDG_CACHE_HOME: `${term.home}/.cache`, ...box.env };
    const act = (...args) =>
      new Promise((resolve) => {
        const child = spawn("node", [CLI, "action", "--browser", key, "--", ...args], { cwd: repo, env });
        let out = "";
        child.stdout.on("data", (chunk) => (out += chunk));
        child.stderr.on("data", (chunk) => (out += chunk));
        child.on("close", (code) => resolve({ code, out }));
      });
    const title = await act("get", "title");
    expect(title.out).toContain("first");
    expect(title.code).toBe(0);
    expect((await act("snapshot")).code).toBe(0);
    expect(fs.existsSync(marker)).toBe(false);
    expect(execFileSync("ps", ["-axww", "-o", "args"], { encoding: "utf8" }).includes(secret)).toBe(false);
    expect((await act("--config", "agent-browser.json", "snapshot")).out).toContain("--config is not available");
  } finally {
    await box.cleanup();
  }
});
