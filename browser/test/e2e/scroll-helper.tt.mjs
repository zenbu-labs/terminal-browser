import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "testingterm";
import { MAC, alive, page, sandbox, until } from "./harness.mjs";

const LONG = page("long.html");
const SHARED = "browsers set to join or host the same socket share one trackpad helper, survive it being killed, and let it exit after the last one quits";
const PRIVATE = "by default every browser gets its own trackpad helper that writes no files and quits with its browser";
const JOIN_NOBODY = "a browser set to join a socket nobody serves never starts a trackpad helper and scrolls by wheel ticks";

function configDir(tmp, settings) {
  const dir = path.join(tmp, "config");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings));
  return dir;
}

function engineLog(term) {
  const state = term.home && path.join(term.home, ".local", "state");
  if (!state || !fs.existsSync(state)) return [];
  return fs
    .readdirSync(state)
    .map((name) => path.join(state, name, "logs", "engine.jsonl"))
    .filter((file) => fs.existsSync(file))
    .flatMap((file) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean))
    .map((line) => JSON.parse(line).message);
}

function helperProcesses() {
  let out;
  try {
    out = execFileSync("lsof", ["-nP", "-c", "native-scroll", "-F", "pRftn"], { encoding: "utf8" });
  } catch {
    return [];
  }
  const found = [];
  let file;
  for (const line of out.split("\n").filter(Boolean)) {
    const [tag, value] = [line[0], line.slice(1)];
    if (tag === "p") found.push({ pid: Number(value), ppid: 0, files: [] });
    else if (tag === "R") found.at(-1).ppid = Number(value);
    else if (tag === "f") found.at(-1).files.push((file = { fd: value, type: "", name: "" }));
    else if (tag === "t") file.type = value;
    else if (tag === "n") file.name = value;
  }
  return found;
}

function sharedHelpers(socket) {
  return helperProcesses()
    .filter((helper) => helper.files.some((file) => file.name === `${socket}.lock`))
    .map((helper) => helper.pid);
}

function parentOf(pid) {
  try {
    return Number(execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).trim());
  } catch {
    return 0;
  }
}

function argsOf(pid) {
  return execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }).trim();
}

function descendsFrom(pid, ancestor) {
  for (let at = parentOf(pid); at > 1; at = parentOf(at)) if (at === ancestor) return true;
  return false;
}

function privateHelpersUnder(daemon) {
  return helperProcesses().filter((helper) => descendsFrom(helper.pid, daemon));
}

function socketFiles(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter((name) => /\.(sock|lock)$/.test(name));
}

function scrollY(title) {
  const found = title.match(/^scroll:(\d+) /);
  return found ? Number(found[1]) : 0;
}

async function scrolls(term, what) {
  const before = scrollY((await term.screen()).title);
  await term.wheel(before > 0 ? -10 : 10, { col: 50, row: 15 });
  // fixme: placeholder copy
  await until(async () => scrollY((await term.screen()).title) !== before, `${what} to scroll`, 10000);
}

(MAC ? test : test.skip)(MAC ? SHARED : `${SHARED} (skipped: the helper is macOS only)`, async ({ launch }) => {
  const tmp = fs.realpathSync(fs.mkdtempSync("/tmp/tb-scroll-"));
  const socket = path.join(tmp, "trackpad.sock");
  const config = configDir(tmp, { trackpadHelper: { joinOrHost: socket } });
  const configured = { TERMINAL_BROWSER_CONFIG_DIR: config, NATIVE_SCROLL_HELPER_IGNORE_INPUT: "1" };
  const first = sandbox(configured);
  const second = sandbox(configured);
  try {
    const a = first.open(launch, [LONG]);
    await expect(a).toHaveTitle(/^(loaded|resized) loads:1 /, { timeout: 60000 });
    // fixme: placeholder copy
    const [helper] = await until(() => sharedHelpers(socket).length === 1 && sharedHelpers(socket), "one helper for the first browser");
    await scrolls(a, "the first browser");
    expect(fs.existsSync(socket)).toBe(true);

    const b = second.open(launch, [LONG]);
    await expect(b).toHaveTitle(/^(loaded|resized) loads:1 /, { timeout: 60000 });
    await scrolls(b, "the second browser");
    expect(sharedHelpers(socket)).toEqual([helper]);

    process.kill(helper, "SIGKILL");
    // fixme: placeholder copy
    const [replacement] = await until(() => {
      const now = sharedHelpers(socket);
      return now.length === 1 && now[0] !== helper && now;
    }, "one replacement helper after the first was killed");
    await scrolls(a, "the first browser after the helper was replaced");
    await scrolls(b, "the second browser after the helper was replaced");

    await a.close();
    await first.cleanup();
    await scrolls(b, "the second browser after the first quit");
    expect(sharedHelpers(socket)).toEqual([replacement]);

    await b.close();
    await second.cleanup();
    // fixme: placeholder copy
    await until(() => sharedHelpers(socket).length === 0, "the helper to exit after the last browser quit", 10000);
    expect(fs.existsSync(socket)).toBe(false);
  } finally {
    await first.cleanup().catch(() => {});
    await second.cleanup().catch(() => {});
    for (const pid of sharedHelpers(socket)) process.kill(pid, "SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

(MAC ? test : test.skip)(MAC ? PRIVATE : `${PRIVATE} (skipped: the helper is macOS only)`, async ({ launch }) => {
  const tmp = fs.realpathSync(fs.mkdtempSync("/tmp/tb-scroll-"));
  const isolated = { TMPDIR: tmp, NATIVE_SCROLL_HELPER_IGNORE_INPUT: "1" };
  const first = sandbox(isolated);
  const second = sandbox(isolated);
  const started = [];
  try {
    const a = first.open(launch, [LONG]);
    await expect(a).toHaveTitle(/^(loaded|resized) loads:1 /, { timeout: 60000 });
    const [{ pid: daemonA }] = await first.browsers();
    // fixme: placeholder copy
    const [helperA] = await until(() => privateHelpersUnder(daemonA).length === 1 && privateHelpersUnder(daemonA), "one helper for the first browser");
    started.push(helperA.pid);
    expect(helperA.files.filter((file) => file.type === "unix").map((file) => file.fd)).toEqual(["0"]);
    expect(argsOf(helperA.pid)).toMatch(/\/native-scroll-helper$/);
    await scrolls(a, "the first browser");

    const b = second.open(launch, [LONG]);
    await expect(b).toHaveTitle(/^(loaded|resized) loads:1 /, { timeout: 60000 });
    const [{ pid: daemonB }] = await second.browsers();
    expect(daemonB).not.toBe(daemonA);
    // fixme: placeholder copy
    const [helperB] = await until(() => privateHelpersUnder(daemonB).length === 1 && privateHelpersUnder(daemonB), "one helper for the second browser");
    started.push(helperB.pid);
    expect(helperB.files.filter((file) => file.type === "unix").map((file) => file.fd)).toEqual(["0"]);
    expect(helperB.pid).not.toBe(helperA.pid);
    await scrolls(b, "the second browser");
    expect(privateHelpersUnder(daemonA).map((helper) => helper.pid)).toEqual([helperA.pid]);

    expect(socketFiles(tmp)).toEqual([]);

    await a.close();
    await first.cleanup();
    // fixme: placeholder copy
    await until(() => !alive(helperA.pid), "the first browser's helper to exit with it", 10000);
    expect(alive(helperB.pid)).toBe(true);
    await scrolls(b, "the second browser after the first quit");

    await b.close();
    await second.cleanup();
    // fixme: placeholder copy
    await until(() => !alive(helperB.pid), "the second browser's helper to exit with it", 10000);
    expect(socketFiles(tmp)).toEqual([]);
  } finally {
    await first.cleanup().catch(() => {});
    await second.cleanup().catch(() => {});
    for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test(JOIN_NOBODY, async ({ launch }) => {
  const tmp = fs.realpathSync(fs.mkdtempSync("/tmp/tb-scroll-"));
  const socket = path.join(tmp, "nobody.sock");
  const config = configDir(tmp, { "debug.logFile": "on", trackpadHelper: { join: socket } });
  const box = sandbox({ TERMINAL_BROWSER_CONFIG_DIR: config, NATIVE_SCROLL_HELPER_IGNORE_INPUT: "1" });
  try {
    const term = box.open(launch, [LONG]);
    await expect(term).toHaveTitle(/^(loaded|resized) loads:1 /, { timeout: 60000 });
    const [{ pid: daemon }] = await box.browsers();
    await until(async () => {
      await term.move({ x: 400, y: 300 });
      return engineLog(term).some((message) => message.includes("falling back to wheel ticks"));
    }, "the engine to give up on the socket and fall back to wheel ticks", 15000);
    await scrolls(term, "the browser by wheel ticks");

    expect(privateHelpersUnder(daemon)).toEqual([]);
    expect(sharedHelpers(socket)).toEqual([]);
    expect(socketFiles(tmp)).toEqual([]);
  } finally {
    await box.cleanup().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
